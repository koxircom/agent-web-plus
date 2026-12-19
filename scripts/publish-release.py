#!/usr/bin/env python3
"""在已有 GitHub 登录的容器中扫描并发布；默认仅预检，不上传。"""
import argparse
import hashlib
import importlib.util
import json
import os
import re
import shutil
import subprocess
import tempfile
import fcntl
from urllib.parse import urlencode, urlsplit
from html.parser import HTMLParser
from pathlib import Path

SPEC = importlib.util.spec_from_file_location('publication', Path(__file__).with_name('check-publication.py'))
SCANNER = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(SCANNER)
REPO = 'koxircom/agent-web-plus'


def gh(*args, allow_missing=False):
    result = subprocess.run(['gh', *args], capture_output=True, text=True,
                            env={**os.environ, 'GH_HOST': 'github.com', 'GH_PROMPT_DISABLED': '1'}, timeout=180)
    if result.returncode:
        if allow_missing and '(HTTP 404)' in result.stderr:
            return None
        # Never echo CLI diagnostics: they may contain credential or local path data.
        raise ValueError('GitHub 操作失败，已停止；请在发布容器内核查认证、网络或权限')
    return result.stdout


def api(endpoint, **kwargs):
    result = gh('api', '--hostname', 'github.com', endpoint, **kwargs)
    return json.loads(result) if result is not None else None


def authentication():
    if not Path('/.dockerenv').exists():
        raise ValueError('发布只能在指定容器中执行，不能回退到本机认证')
    if any(os.environ.get(name) for name in ('GH_TOKEN', 'GITHUB_TOKEN', 'GH_ENTERPRISE_TOKEN', 'GITHUB_ENTERPRISE_TOKEN')):
        raise ValueError('发布入口只使用容器已保存的认证，不接受环境变量令牌覆盖')
    gh('auth', 'status', '--hostname', 'github.com')
    login = api('user')['login']
    if login != REPO.split('/')[0]:
        raise ValueError('容器登录账号与指定仓库所有者不一致')
    permissions = api('repos/' + REPO).get('permissions', {})
    if not (permissions.get('push') or permissions.get('admin')):
        raise ValueError('容器现有认证没有仓库发布权限')
    return {'account': login, 'repository': REPO, 'authentication': 'container-saved-gh'}


BLOCKED_QUALITY_CHECK_STATUSES = {'failed', 'skipped', 'not_run', 'blocked'}


def validate_quality_report(report_path, target_sha, asset_paths):
    path = Path(report_path)
    if path.is_symlink() or not path.is_file():
        raise ValueError('质量报告文件不存在或不是普通文件，禁止发布')
    report = json.loads(path.read_text(encoding='utf-8'))
    if not isinstance(report, dict):
        raise ValueError('质量报告必须是 JSON 对象')
    if report.get('dirty') is not False:
        raise ValueError('质量报告显示工作区存在未提交改动或状态未确认，禁止发布')
    source_sha = report.get('sourceSha')
    if not isinstance(source_sha, str) or not re.fullmatch(r'[0-9a-f]{40}', source_sha) or source_sha != target_sha:
        raise ValueError('质量报告 sourceSha 与发布目标提交不一致，已拒绝陈旧报告')
    checks = report.get('checks')
    if not isinstance(checks, list) or not checks:
        raise ValueError('质量报告缺少有效检查项（checks），禁止发布')
    checks_by_name = {}
    for check in checks:
        if not isinstance(check, dict):
            raise ValueError('质量报告检查项格式无效')
        name = check.get('name') or 'unknown'
        status = check.get('status')
        if status in BLOCKED_QUALITY_CHECK_STATUSES or status != 'passed':
            raise ValueError(f'质量报告存在未通过的检查项（{name}: {status}），禁止发布')
        exit_code = check.get('exitCode')
        if exit_code is not None and exit_code != 0:
            raise ValueError(f'质量报告检查项退出码非零（{name}: {exit_code}），禁止发布')
        checks_by_name[name] = check
    required_checks = report.get('requiredChecks')
    if isinstance(required_checks, list):
        for req_name in required_checks:
            if req_name not in checks_by_name or checks_by_name[req_name].get('status') != 'passed':
                raise ValueError(f'质量报告缺少必需的关键检查项：{req_name}')
    artifacts = report.get('artifacts')
    if not isinstance(artifacts, list):
        raise ValueError('质量报告缺少 artifacts 列表，禁止发布')
    artifact_map = {}
    for item in artifacts:
        if not isinstance(item, dict):
            raise ValueError('质量报告 artifacts 项格式无效')
        name = item.get('name')
        sha = item.get('sha256')
        if not isinstance(name, str) or not name or not isinstance(sha, str) or not re.fullmatch(r'[0-9a-f]{64}', sha):
            raise ValueError('质量报告 artifacts 条目缺少有效名称或 SHA256')
        if name in artifact_map and artifact_map[name] != sha:
            raise ValueError(f'质量报告 artifacts 存在重复且冲突的指纹：{name}')
        artifact_map[name] = sha
    for asset_path in asset_paths:
        actual_sha = digest(asset_path)
        expected_sha = artifact_map.get(asset_path.name)
        if expected_sha is None:
            raise ValueError(f'发布附件未列入质量报告 artifacts：{asset_path.name}')
        if expected_sha != actual_sha:
            raise ValueError(f'发布附件 SHA256 与质量报告 artifacts 不一致：{asset_path.name}')
    return {
        'sourceSha': source_sha,
        'dirty': False,
        'checksCount': len(checks),
        'verifiedAssets': [p.name for p in asset_paths],
    }


def digest(path):
    with path.open('rb') as stream:
        return hashlib.file_digest(stream, 'sha256').hexdigest()


def tag_commit(tag):
    obj = api(f'repos/{REPO}/git/ref/tags/{tag}')['object']
    for _ in range(5):
        if obj['type'] == 'commit':
            return obj['sha']
        if obj['type'] != 'tag':
            break
        obj = api(f'repos/{REPO}/git/tags/{obj["sha"]}')['object']
    raise ValueError('远程标签未指向有效提交')


def release_for_tag(tag):
    # The tag endpoint can omit drafts. The authenticated list includes them.
    release = api(f'repos/{REPO}/releases/tags/{tag}', allow_missing=True)
    if release is not None:
        return release
    for page in range(1, 21):
        rows = api(f'repos/{REPO}/releases?per_page=100&page={page}')
        matches = [row for row in rows if row['tag_name'] == tag]
        if len(matches) > 1:
            raise ValueError('同一标签存在多个 Release，已停止')
        if matches:
            return matches[0]
        if len(rows) < 100:
            return None
    raise ValueError('Release 查询超过范围，已停止；请核查指定标签')


def publish_readme_video(args, receipt):
    """Upload a scanned native GitHub video, without creating an issue or Release."""
    if (args.tag or args.notes_file or args.append_media_to or args.finalize_draft
            or len(args.asset) != 1 or not re.fullmatch(r'[0-9a-f]{40}', args.target or '')):
        raise ValueError('README 视频需指定一个 MP4 和当前 main 完整提交，不接受 Release 参数')
    source = args.asset[0]
    if source.is_symlink() or not source.is_file() or source.suffix.lower() != '.mp4' or not 0 < source.stat().st_size <= 10_000_000:
        raise ValueError('README 视频必须为不超过 10 MB 的普通 MP4 文件')
    with tempfile.TemporaryDirectory(prefix='agent-web-readme-video-') as temporary:
        stage = Path(temporary)
        video = stage / 'introduction.mp4'
        shutil.copyfile(source, video)
        receipt['scans'] = [SCANNER.inspect(args.root.resolve()), SCANNER.inspect_artifact(video)]
        if any(scan['status'] != 'passed' for scan in receipt['scans']):
            raise ValueError('源码或视频脱敏扫描失败，禁止上传')
        receipt.update(authentication())
        repo = api('repos/' + REPO)
        head = api(f'repos/{REPO}/git/ref/heads/main')['object']['sha']
        if head != args.target:
            raise ValueError('远程 main 已变化，请重新核对介绍页')
        fingerprint = digest(video)
        receipt.update(videoSha256=fingerprint, target=head)
        if not args.apply:
            receipt['status'] = 'readme-video-preflight-passed'
            return
        # One durable operation per reviewed file. Unknown uploads are not replayed.
        directory = Path.home() / '.local/state/agent-web-publisher/readme-videos'
        directory.mkdir(parents=True, exist_ok=True, mode=0o700)
        with (directory / 'upload.lock').open('a') as lock:
            fcntl.flock(lock, fcntl.LOCK_EX)
            ledger = directory / (fingerprint + '.json')
            prior = None
            if ledger.exists():
                prior = json.loads(ledger.read_text())
                if prior.get('status') not in ('verified', 'uploaded-awaiting-verification'):
                    raise ValueError('已有视频上传结果待核对，禁止重复上传')
                if prior['status'] == 'verified':
                    receipt.update(status='readme-video-verified', url=prior['url'], reused=True)
                    return
            def save(value):
                temporary = ledger.with_suffix('.tmp')
                temporary.write_text(json.dumps(value))
                temporary.chmod(0o600)
                temporary.replace(ledger)
            if prior:
                url = prior['url']
            else:
                save({'status': 'uploading', 'sha256': fingerprint})
                # Same endpoint and wire format as github/cli internal/attachments.
                query = urlencode({'name': source.name, 'content_type': 'video/mp4', 'repository_id': repo['id']})
                result = json.loads(gh('api', '--hostname', 'github.com', '--method', 'POST',
                    'https://uploads.github.com/user-attachments/assets?' + query,
                    '-H', 'Content-Type: application/octet-stream', '--input', str(video)))
                url = result.get('url', '')
            if not re.fullmatch(r'https://github\.com/user-attachments/assets/[0-9a-f-]{36}', url):
                raise ValueError('视频上传返回了非预期地址，请核查上传记录')
            save({'status': 'uploaded-awaiting-verification', 'url': url, 'sha256': fingerprint})
            # GitHub's renderer issues a short-lived playback URL. An attachment
            # not yet referenced in a README can return 404 at its canonical URL.
            # Do not persist or print the scoped URL; publish only the canonical one.
            class VideoSource(HTMLParser):
                src = None
                def handle_starttag(self, tag, attrs):
                    if tag == 'video':
                        self.src = dict(attrs).get('src')
            parser = VideoSource()
            parser.feed(gh('api', '--hostname', 'github.com', 'markdown', '-f', 'mode=gfm',
                           '-f', 'context=' + REPO, '-f', 'text=' + url))
            media = urlsplit(parser.src or '')
            if (media.scheme != 'https' or media.hostname not in ('private-user-images.githubusercontent.com', 'user-images.githubusercontent.com')
                    or url.rsplit('/', 1)[1] not in media.path or not media.path.endswith('.mp4')):
                raise ValueError('GitHub 未生成预期的视频播放器，已保留上传记录')
            downloaded = stage / 'downloaded.mp4'
            download = subprocess.run(['curl', '--fail', '--location', '--silent', '--show-error',
                '--max-time', '180', '--output', str(downloaded), parser.src], capture_output=True, timeout=190)
            if download.returncode or digest(downloaded) != fingerprint:
                raise ValueError('视频回读校验失败，已保留上传地址，禁止重新上传')
            save({'status': 'verified', 'url': url, 'sha256': fingerprint})
            receipt.update(status='readme-video-verified', url=url, reused=bool(prior))


def append_media(args, receipt, stage, existing):
    """Explicitly add one reviewed video; never replace software assets or tags."""
    if (not existing or existing['id'] != args.append_media_to or existing['draft']
            or existing.get('author', {}).get('login') != receipt['account']):
        raise ValueError('指定公开 Release 身份或所有者不符，禁止追加媒体')
    if (getattr(args, 'finalize_draft', None) is not None
            or len(args.asset) != 1 or args.asset[0].suffix.lower() != '.mp4'):
        raise ValueError('追加媒体入口只接受一个 MP4，不接受草稿或软件包')
    def snapshot(release):
        return {a['name']: (a['id'], a['size'], a.get('digest')) for a in release['assets']}
    before = snapshot(existing)
    name = args.asset[0].name
    if name.casefold() in {n.casefold() for n in before}:
        raise ValueError('同名附件已存在，禁止覆盖或自动重传')
    video = stage / name
    receipt.update(appendMediaReleaseId=existing['id'],
                   assets=[{'name': name, 'size': video.stat().st_size, 'sha256': digest(video)}])
    old_body = existing.get('body') or ''
    addition = (stage / args.notes_file.name).read_text().strip()
    new_body = old_body.rstrip() + '\n\n' + addition + '\n'
    notes = stage / 'combined-release-notes.md'
    notes.write_text(new_body)
    scan = SCANNER.inspect_artifact(notes)
    receipt['scans'].append({'kind': 'combined-release-notes', **scan})
    if scan['status'] != 'passed':
        raise ValueError('原有说明与新增视频说明的合并扫描未通过')
    if not args.apply:
        receipt['status'] = 'media-preflight-passed'
        return
    current = release_for_tag(args.tag)
    if (not current or current['id'] != existing['id'] or current['draft']
            or snapshot(current) != before or (current.get('body') or '') != old_body):
        raise ValueError('Release 在预检后发生变化，已停止追加')
    receipt['phase'] = 'upload-media'
    gh('release', 'upload', args.tag, str(video), '--repo', 'https://github.com/' + REPO)
    receipt['phase'] = 'verify-media'
    updated = release_for_tag(args.tag)
    if (not updated or updated['id'] != existing['id'] or updated['draft']
            or (updated.get('body') or '') != old_body):
        raise ValueError('Release 在上传中发生变化，已停止修改说明')
    after = snapshot(updated)
    if set(after) != set(before) | {name} or any(after[n] != value for n, value in before.items()):
        raise ValueError('原有附件或新增附件集合发生变化，已停止')
    downloads = stage / 'downloaded'
    downloads.mkdir()
    gh('release', 'download', args.tag, '--repo', 'https://github.com/' + REPO,
       '--pattern', name, '--dir', str(downloads))
    if digest(downloads / name) != receipt['assets'][0]['sha256']:
        raise ValueError('视频下载回读指纹不一致，已停止；不会自动重传')
    receipt['phase'] = 'append-media-notes'
    payload = stage / 'release-update.json'
    payload.write_text(json.dumps({'body': new_body}))
    gh('api', '--hostname', 'github.com', '--method', 'PATCH',
       f'repos/{REPO}/releases/{existing["id"]}', '--input', str(payload))
    published = release_for_tag(args.tag)
    if (not published or published['id'] != existing['id'] or published['draft']
            or published.get('body') != new_body or snapshot(published) != after):
        raise ValueError('视频发布回读不一致，需要核查；不会自动重传')
    receipt.update(status='media-published-and-verified', url=published['html_url'],
                   videoUrl=next(a['browser_download_url'] for a in published['assets'] if a['name'] == name),
                   preservedAssets=sorted(before))


def publish(args, receipt):
    if not re.fullmatch(r'v\d+\.\d+\.\d+(?:-[A-Za-z0-9.-]+)?', args.tag or ''):
        raise ValueError('必须指定合法版本标签')
    if not re.fullmatch(r'[0-9a-f]{40}', args.target or ''):
        raise ValueError('必须指定已经推送的完整提交 SHA')
    root = args.root.resolve()
    if json.loads((root / 'package.json').read_text())['version'] != args.tag[1:]:
        raise ValueError('源码版本与发布标签不一致')
    if not args.asset or not args.notes_file:
        raise ValueError('必须指定附件和发布说明')
    inputs = [*args.asset, args.notes_file]
    if len({p.name for p in inputs}) != len(inputs):
        raise ValueError('附件与发布说明不能重名')
    if any(not re.fullmatch(r'[A-Za-z0-9][A-Za-z0-9._-]*', p.name) for p in inputs):
        raise ValueError('附件文件名只能包含字母、数字、点、横线与下划线')
    for path in inputs:
        if path.is_symlink() or not path.is_file():
            raise ValueError('附件与发布说明必须是普通文件')
        if path.stat().st_size > SCANNER.MAX_TOTAL:
            raise ValueError('附件超过扫描大小限制')
    # The same immutable staging copies are scanned, uploaded and hashed.
    with tempfile.TemporaryDirectory(prefix='agent-web-release-') as temporary:
        stage = Path(temporary)
        for path in inputs:
            shutil.copyfile(path, stage / path.name)
        scans = [{'kind': 'source', **SCANNER.inspect(root)}]
        scans += [{'kind': 'attachment', 'name': p.name, **SCANNER.inspect_artifact(stage / p.name)} for p in inputs]
        receipt['scans'] = scans
        if any(scan['status'] != 'passed' for scan in scans):
            raise ValueError('脱敏扫描未通过，禁止创建 Release 或上传任何附件')
        quality_report = getattr(args, 'quality_report', None)
        if args.apply and quality_report is None and hasattr(args, 'quality_report'):
            raise ValueError('执行正式发布（--apply）必须提供 --quality-report 质量报告')
        if quality_report is not None:
            receipt['qualityReport'] = validate_quality_report(
                quality_report, args.target, [stage / p.name for p in args.asset]
            )
        receipt.update(authentication())
        if tag_commit(args.tag) != args.target:
            raise ValueError('远程标签与指定提交不一致')
        existing = release_for_tag(args.tag)
        if getattr(args, 'append_media_to', None) is not None:
            append_media(args, receipt, stage, existing)
            return
        finalize_id = getattr(args, 'finalize_draft', None)
        if finalize_id is not None:
            if (not existing or existing['id'] != finalize_id or not existing['draft']
                    or existing.get('author', {}).get('login') != receipt['account']):
                raise ValueError('指定草稿身份或所有者不符，禁止继续公开')
            receipt['resumedDraftId'] = finalize_id
        elif existing is not None:
            raise ValueError('该版本 Release 已存在；禁止覆盖或追加未审核附件')
        assets = [stage / p.name for p in args.asset]
        receipt['assets'] = [{'name': p.name, 'size': p.stat().st_size, 'sha256': digest(p)} for p in assets]
        if not args.apply:
            receipt['status'] = 'preflight-passed'
            return
        repository = 'https://github.com/' + REPO
        if finalize_id is None:
            receipt['phase'] = 'create-draft'
            gh('release', 'create', args.tag, '--repo', repository, '--verify-tag', '--draft',
               '--title', args.tag, '--notes-file', str(stage / args.notes_file.name))
            receipt['draftCreated'] = True
            receipt['phase'] = 'upload-assets'
            gh('release', 'upload', args.tag, *map(str, assets), '--repo', repository)
        receipt['phase'] = 'verify-draft'
        release = release_for_tag(args.tag)
        if not release or not release['draft'] or {a['name'] for a in release['assets']} != {p.name for p in assets}:
            raise ValueError('草稿附件集合不一致，已停止公开发布')
        receipt['phase'] = 'verify-downloads'
        if finalize_id is not None and (release['id'] != finalize_id
                or release.get('author', {}).get('login') != receipt['account']):
            raise ValueError('草稿在核验中发生变化，已停止')
        downloads = stage / 'downloaded'
        downloads.mkdir()
        for asset in receipt['assets']:
            gh('release', 'download', args.tag, '--repo', repository, '--pattern', asset['name'], '--dir', str(downloads))
            if digest(downloads / asset['name']) != asset['sha256']:
                raise ValueError('上传附件下载回读指纹不一致，草稿未公开')
        prerelease = '-' in args.tag
        receipt['phase'] = 'publish-draft'
        if finalize_id is not None:
            # Address the inspected draft by ID, never a newly resolved tag.
            gh('api', '--hostname', 'github.com', '--method', 'PATCH',
               f'repos/{REPO}/releases/{finalize_id}', '-F', 'draft=false',
               '-F', 'prerelease=' + str(prerelease).lower(),
               '-f', 'make_latest=' + str(not prerelease).lower())
        else:
            gh('release', 'edit', args.tag, '--repo', repository, '--draft=false',
               '--prerelease=' + str(prerelease).lower(), '--latest=' + str(not prerelease).lower())
        receipt['phase'] = 'verify-public-release'
        published = api(f'repos/{REPO}/releases/tags/{args.tag}')
        if published['draft'] or published['prerelease'] != prerelease:
            raise ValueError('发布状态回读不一致，需要人工核查')
        if not prerelease and api(f'repos/{REPO}/releases/latest')['tag_name'] != args.tag:
            raise ValueError('Latest 版本回读不一致，需要人工核查')
        receipt.update(status='published-and-verified', url=published['html_url'])


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--root', type=Path, default=Path(__file__).resolve().parents[1])
    parser.add_argument('--tag')
    parser.add_argument('--target')
    parser.add_argument('--asset', type=Path, action='append', default=[])
    parser.add_argument('--notes-file', type=Path)
    parser.add_argument('--apply', action='store_true')
    parser.add_argument('--finalize-draft', type=int, metavar='RELEASE_ID', help='显式核验指定自有草稿并公开；不创建草稿或上传附件')
    parser.add_argument('--append-media-to', type=int, metavar='RELEASE_ID', help='向指定自有公开 Release 追加一个扫描通过的 MP4；不覆盖已有附件')
    parser.add_argument('--check-auth', action='store_true')
    parser.add_argument('--readme-video', action='store_true', help='上传扫描通过的 GitHub README 原生播放器视频；不创建 issue 或 Release')
    parser.add_argument('--report', type=Path)
    parser.add_argument('--quality-report', type=Path, help='质量报告 JSON 路径（--apply 发布必填，预检传入时同样强制校验）')
    args = parser.parse_args()
    receipt = {'repository': REPO, 'tag': args.tag, 'apply': args.apply, 'status': 'failed', 'draftCreated': False}
    try:
        if args.check_auth:
            if args.apply:
                raise ValueError('认证预检不能同时指定 --apply')
            receipt.update(authentication(), status='authentication-verified')
        elif args.readme_video:
            publish_readme_video(args, receipt)
        else:
            if args.apply and not args.quality_report:
                raise ValueError('执行正式发布（--apply）必须提供 --quality-report 质量报告')
            publish(args, receipt)
    except json.JSONDecodeError:
        receipt['error'] = '发布元数据不是有效 JSON，已停止'
    except ValueError as error:
        receipt['error'] = str(error)
    except (OSError, KeyError, subprocess.SubprocessError):
        receipt['error'] = '发布未完成；请核查脱敏报告、容器认证及远程标签。已创建的草稿保留供核查，不自动重试上传。'
    if args.report:
        args.report.write_text(json.dumps(receipt, ensure_ascii=False, indent=2) + '\n')
    print(json.dumps(receipt, ensure_ascii=False, indent=2))
    return 1 if receipt['status'] == 'failed' else 0


if __name__ == '__main__':
    raise SystemExit(main())
