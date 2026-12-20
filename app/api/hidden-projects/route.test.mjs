import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdir, mkdtemp, rm} from 'node:fs/promises';
import {join} from 'node:path';
import {createJiti} from 'jiti';

const root = join(process.cwd(), 'tmp'); await mkdir(root, {recursive:true});
const dir = await mkdtemp(join(root, 'hidden-projects-route-'));
process.env.PI_CODING_AGENT_DIR = dir;
test.after(() => rm(dir, {recursive:true, force:true}));
const {GET, POST} = await createJiti(import.meta.url, {tsconfigPaths:true}).import('./route.ts');
const item = {engine:'codex', connectionId:'fixture', key:'codex:/fixture/project', root:'/fixture/project'};
const request = (method, body, extra={}) => new Request('http://localhost/api/hidden-projects', {method, headers:{host:'localhost', ...(body ? {'content-type':'application/json'} : {}), ...extra}, ...(body ? {body:JSON.stringify(body)} : {})});

test('authenticated same-origin route persists a hide and restores it for another client', async () => {
  assert.deepEqual((await (await GET(request('GET'))).json()).projects, []);
  let response = await POST(request('POST',{project:item,hidden:true}));
  assert.equal(response.status,200); assert.deepEqual((await response.json()).projects,[item]);
  response = await GET(request('GET')); assert.deepEqual((await response.json()).projects,[item]);
  response = await POST(request('POST',{project:item,hidden:false}));
  assert.equal(response.status,200); assert.deepEqual((await response.json()).projects,[]);
  assert.equal((await POST(request('POST',{project:item,hidden:true},{origin:'https://untrusted.invalid','sec-fetch-site':'cross-site'}))).status,403);
  assert.equal((await POST(request('POST',{project:{...item,key:''},hidden:true}))).status,400);
  assert.deepEqual((await (await GET(request('GET'))).json()).projects,[]);
});
