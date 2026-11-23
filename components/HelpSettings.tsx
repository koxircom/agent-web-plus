"use client";
import { useId, useState, type KeyboardEvent } from "react";
import { buildTabFaviconSvg, type TabStatusSnapshot } from "@/lib/tab-favicon";
import styles from "./HelpSettings.module.css";
const topics = [{ id: "status", label: "标签通知" }, { id: "images", label: "图片功能" }, { id: "operations", label: "特殊操作" }] as const;
type Topic = typeof topics[number]["id"];
const indicators: { title: string; detail: string; status: TabStatusSnapshot }[] = [
  { title: "原有 AWP Logo", detail: "没有运行、待回复或未读结果时，恢复原有应用图标。", status: {} },
  { title: "白色圆圈", detail: "当前项目有会话正在运行。", status: { running: 1 } },
  { title: "黄色圆圈", detail: "有会话等待你选择、确认或输入；优先于白圈显示。", status: { attention: 1 } },
  { title: "白色圆点", detail: "有已结束但尚未读的结果；全部已读后白点消失。", status: { completed: 1 } },
  { title: "白圈 + 白点", detail: "既有运行中的会话，也有已结束但尚未读的结果。", status: { running: 1, completed: 1 } },
  { title: "黄圈 + 白点", detail: "既有待你回复的请求，也有已结束但尚未读的结果。", status: { attention: 1, completed: 1 } },
  { title: "灰色虚线圈", detail: "状态暂时未知或更新已过期，不能据此判断任务结束。", status: { healthy: false } },
];
export function HelpSettings({ engine }: { engine: "pi" | "codex" }) {
  const [topic, setTopic] = useState<Topic>("status"); const id = useId();
  function navigate(event: KeyboardEvent<HTMLButtonElement>, index: number) {
    const next = event.key === "ArrowRight" ? (index + 1) % topics.length : event.key === "ArrowLeft" ? (index + topics.length - 1) % topics.length : event.key === "Home" ? 0 : event.key === "End" ? topics.length - 1 : -1;
    if (next < 0) return; event.preventDefault(); setTopic(topics[next].id);
    event.currentTarget.parentElement?.querySelectorAll<HTMLButtonElement>('[role="tab"]')[next]?.focus();
  }
  return <section className={styles.help} aria-label="帮助">
    <h2 className="settings-general-title">帮助</h2>
    <div className={styles.tabs} role="tablist" aria-label="帮助主题">
      {topics.map((item, index) => <button type="button" role="tab" id={id + item.id} aria-controls={id + "panel"} aria-selected={topic === item.id} tabIndex={topic === item.id ? 0 : -1} key={item.id} onClick={() => setTopic(item.id)} onKeyDown={event => navigate(event, index)}>{item.label}</button>)}
    </div>
    <div role="tabpanel" id={id + "panel"} aria-labelledby={id + topic} tabIndex={0} className={styles.panel}>
      {topic === "status" && <>
        <p className={styles.intro}>圆圈看运行与待回复，圆点看未读结果。全部已读时没有白点；黄圈优先于白圈。</p>
        <p className={styles.intro}>已读状态按当前浏览器标签保存，刷新可恢复；不同标签与设备不保证同步。</p>
          <div className={styles.cards}>{indicators.map(item => <article className={styles.indicator} key={item.title}>
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img width="40" height="40" alt="" src={"data:image/svg+xml," + encodeURIComponent(buildTabFaviconSvg(engine, item.status))} />
          <div><h3>{item.title}</h3><p>{item.detail}</p></div>
        </article>)}</div>
        <p className={styles.note}>标记汇总当前引擎、当前项目的会话，不只代表眼前这一条。白点直径为外圈半径；已结束不等于任务验收通过。</p>
      </>}
      {topic === "images" && <div className={styles.cards}>
        <article><h3>添加图片</h3><p>用输入区附件入口选图，也可粘贴剪贴板图片，或将图片拖入输入区。</p></article>
        <article><h3>发送前核对</h3><p>确认图片已出现在附件区，再和文字一起发送；上传或处理失败时先查看提示。</p></article>
        <article><h3>打开大图</h3><p>点击支持预览的图片查看大图。按 Esc、点击关闭按钮或预览背景可退出。</p></article>
        <article><h3>图片不等于自动生图</h3><p>上传与预览是图片附件功能；是否能够理解或生成图片取决于所用模型与工具。</p></article>
      </div>}
      {topic === "operations" && <div className={styles.cards}>
        <article><h3>发送与换行</h3><p>桌面默认 Enter 发送、Shift + Enter 换行。手机默认 Enter 换行，也可使用发送按钮；行为受相关增强设置影响。</p></article>
        <article><h3>指令与文件引用</h3><p>输入 / 查看可用指令，输入 @ 查找文件。先核对候选项，再选择使用。</p></article>
        <article><h3>快速打开设置</h3><p>设置快捷入口可直达对应页；自定义快捷入口支持双击移除，不会删除设置内容。</p></article>
        <article><h3>退出图片预览</h3><p>先关闭最上层图片预览，再继续原来的操作；关闭后焦点会回到打开预览的按钮。</p></article>
      </div>}
    </div>
  </section>;
}
