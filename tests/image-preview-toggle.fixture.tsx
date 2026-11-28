import { createRoot, type Root } from "react-dom/client";
import { I18nProvider } from "@/hooks/useI18n";
import { ImagePreview } from "@/components/ImagePreview";

interface FixtureImage {
  data: string;
  mimeType: string;
  previewUrl: string;
}

interface FixtureEditContext {
  index: number;
  expectedImage: FixtureImage;
  sessionKey: string;
  replace: (replacement: { data: string; mimeType: string; previewUrl?: string }) => Promise<boolean>;
}

interface FixtureGalleryContext {
  items: Array<{ src: string; alt: string; editContext: FixtureEditContext }>;
  initialIndex: number;
}

interface FixtureOpenCall {
  src: string;
  alt: string;
  context: FixtureEditContext;
  gallery: FixtureGalleryContext;
}

interface ImagePreviewFixtureApi {
  mount: () => void;
  unmount: () => void;
  setEnabled: (enabled: boolean) => void;
  getLastOpen: () => {
    count: number;
    src: string;
    alt: string;
    sameEditContext: boolean;
    sameGalleryContext: boolean;
    index: number;
    sessionKey: string;
  } | null;
  replaceFromLastOpen: (data: string) => Promise<boolean>;
  makeAttachmentStale: () => void;
  resetAttachment: () => void;
  getAttachedImageData: () => string | null;
  getOptionalLoads: () => string[];
  getPluginReads: () => number;
}

interface FixtureBrowserWindow {
  __IMAGE_PREVIEW_ENABLED__: boolean;
  __IMAGE_PREVIEW_OPEN_CALLS__: FixtureOpenCall[];
  __IMAGE_PREVIEW_OPTIONAL_LOADS__: string[];
  __IMAGE_PREVIEW_PLUGIN_READS__: number;
  __PI_ENH_IS_PLUGIN_ENABLED__: (id: string) => boolean;
  __PI_ENH_OPEN_IMAGE_ZOOM__: (src: string, alt: string, context: unknown, gallery: unknown) => void;
  __PI_ENH_LOAD_OPTIONAL__: (name: string) => Promise<unknown>;
  __IMAGE_PREVIEW_FIXTURE__: ImagePreviewFixtureApi;
}

const fixtureCanvas = document.createElement("canvas");
fixtureCanvas.width = 640;
fixtureCanvas.height = 480;
const fixtureContext = fixtureCanvas.getContext("2d")!;
fixtureContext.fillStyle = "#f4f4f4";
fixtureContext.fillRect(0, 0, fixtureCanvas.width, fixtureCanvas.height);
const samplePng = fixtureCanvas.toDataURL("image/png");
const initialImage: FixtureImage = { data: "fixture-original", mimeType: "image/png", previewUrl: samplePng };
const attachedImages: FixtureImage[] = [initialImage];
const editContext = {
  index: 0,
  expectedImage: initialImage,
  sessionKey: "image-preview-fixture-session",
  replace: async (replacement: { data: string; mimeType: string; previewUrl?: string }) => {
    if (attachedImages[0] !== initialImage) return false;
    attachedImages[0] = {
      data: replacement.data,
      mimeType: replacement.mimeType,
      previewUrl: replacement.previewUrl || `data:${replacement.mimeType};base64,${replacement.data}`,
    };
    return true;
  },
};
const galleryContext = {
  items: [{ src: samplePng, alt: "合成附件", editContext }],
  initialIndex: 0,
};

const fixtureWindow = window as unknown as FixtureBrowserWindow;
fixtureWindow.__IMAGE_PREVIEW_ENABLED__ = true;
fixtureWindow.__IMAGE_PREVIEW_OPEN_CALLS__ = [];
fixtureWindow.__IMAGE_PREVIEW_OPTIONAL_LOADS__ = [];
fixtureWindow.__IMAGE_PREVIEW_PLUGIN_READS__ = 0;
fixtureWindow.__PI_ENH_IS_PLUGIN_ENABLED__ = (id: string) => {
  fixtureWindow.__IMAGE_PREVIEW_PLUGIN_READS__ += 1;
  return id === "composer-image-zoom" && fixtureWindow.__IMAGE_PREVIEW_ENABLED__ === true;
};
fixtureWindow.__PI_ENH_OPEN_IMAGE_ZOOM__ = (src: string, alt: string, context: unknown, gallery: unknown) => {
  fixtureWindow.__IMAGE_PREVIEW_OPEN_CALLS__.push({
    src,
    alt,
    context: context as FixtureEditContext,
    gallery: gallery as FixtureGalleryContext,
  });
};
fixtureWindow.__PI_ENH_LOAD_OPTIONAL__ = async (name: string) => {
  fixtureWindow.__IMAGE_PREVIEW_OPTIONAL_LOADS__.push(name);
  return {};
};

function Fixture() {
  return (
    <I18nProvider initialLocale="zh-CN">
      <main>
        <ImagePreview
          className="composer-image-preview-trigger"
          src={initialImage.previewUrl}
          alt="合成附件"
          nativeOwner
          editContext={editContext}
          galleryContext={galleryContext}
        >
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src={initialImage.previewUrl} alt="合成附件缩略图" style={{ width: 44, height: 44, objectFit: "cover" }} />
        </ImagePreview>
        <ImagePreview className="ordinary-image-preview-trigger" src={samplePng} alt="普通图片">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src={samplePng} alt="普通图片缩略图" style={{ width: 44, height: 44, objectFit: "cover" }} />
        </ImagePreview>
      </main>
    </I18nProvider>
  );
}

const root: Root = createRoot(document.getElementById("root")!);
const api = {
  mount() {
    root.render(<Fixture />);
  },
  unmount() {
    root.render(null);
  },
  setEnabled(enabled: boolean) {
    fixtureWindow.__IMAGE_PREVIEW_ENABLED__ = enabled;
  },
  getLastOpen() {
    const last = fixtureWindow.__IMAGE_PREVIEW_OPEN_CALLS__.at(-1);
    return last ? {
      count: fixtureWindow.__IMAGE_PREVIEW_OPEN_CALLS__.length,
      src: last.src,
      alt: last.alt,
      sameEditContext: last.context === editContext,
      sameGalleryContext: last.gallery === galleryContext,
      index: last.context?.index,
      sessionKey: last.context?.sessionKey,
    } : null;
  },
  async replaceFromLastOpen(data: string) {
    const last = fixtureWindow.__IMAGE_PREVIEW_OPEN_CALLS__.at(-1);
    return await last?.context?.replace?.({ data, mimeType: "image/png", previewUrl: samplePng }) ?? false;
  },
  makeAttachmentStale() {
    attachedImages[0] = { ...initialImage, data: "newer-attached-image" };
  },
  resetAttachment() {
    attachedImages[0] = initialImage;
  },
  getAttachedImageData() {
    return attachedImages[0]?.data ?? null;
  },
  getOptionalLoads() {
    return [...fixtureWindow.__IMAGE_PREVIEW_OPTIONAL_LOADS__];
  },
  getPluginReads() {
    return fixtureWindow.__IMAGE_PREVIEW_PLUGIN_READS__;
  },
};

fixtureWindow.__IMAGE_PREVIEW_FIXTURE__ = api;
api.mount();

