import { createRoot } from "react-dom/client";
import { I18nProvider } from "@/hooks/useI18n";
import { ImagePreview } from "@/components/ImagePreview";
import { NativeHistoryImageContext } from "@/components/NativeHistoryImageContext";

const image = `data:image/svg+xml,${encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64"><rect width="64" height="64" fill="teal"/></svg>')}`;
const tiny = `data:image/svg+xml,${encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="8" height="8"><rect width="8" height="8" fill="teal"/></svg>')}`;
let enabled = true;
let opened = 0;
let added = "";
Object.assign(window, {
  __PI_ENH_IS_PLUGIN_ENABLED__: (id: string) => id === "image-dblclick-preview" && enabled,
  __PI_ENH_OPEN_HISTORY_IMAGE__: () => { opened += 1; return true; },
  __HISTORY_IMAGE_FIXTURE__: {
    setEnabled(value: boolean) { enabled = value; window.dispatchEvent(new CustomEvent("pi:image-dblclick-preview-preferences-change", { detail: { enabled: value } })); },
    opened: () => opened,
    added: () => added,
  },
});
createRoot(document.getElementById("root")!).render(
  <I18nProvider initialLocale="zh-CN">
    <main>
      <NativeHistoryImageContext.Provider value={{ addImage: async item => { added = item.src; return true; } }}>
        <div data-message-role="user">
          <ImagePreview className="history-default" src={image}><img src={image} alt="普通图片" /></ImagePreview>
          <ImagePreview className="history-custom" src={image}><img src={image} alt="自定义标题" title="原始标题" /></ImagePreview>
          <ImagePreview className="history-tiny" src={tiny}><img src={tiny} alt="小图" /></ImagePreview>
        </div>
        <div data-message-role="assistant"><ImagePreview className="history-other" src={image}><img src={image} alt="其他消息" /></ImagePreview></div>
      </NativeHistoryImageContext.Provider>
    </main>
  </I18nProvider>,
);
