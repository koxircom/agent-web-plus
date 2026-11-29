import coreWebVitals from "eslint-config-next/core-web-vitals";
import typescript from "eslint-config-next/typescript";

const eslintConfig = [
  // Ignore external demo app, build outputs, and vendored/generated bundles.
  {
    ignores: [
      ".next/**",
      "demo/**",
      "tmp/**",
      "enhancements/pi-web-enhancements.js",
      "public/pi-web-enhancements.js",
      "public/pi-web-assets/**",
      "public/pdfjs/**",
      "public/vendor/**",
      "bin/session-history-worker.cjs",
    ],
  },
  ...coreWebVitals,
  ...typescript,
  {
    rules: {
      "react-hooks/immutability": "off",
      "react-hooks/refs": "off",
      "react-hooks/set-state-in-effect": "off",
    },
  },
  {
    files: ["**/*.cjs", "bin/**/*.js"],
    rules: {
      "@typescript-eslint/no-require-imports": "off",
    },
  },
];

export default eslintConfig;
