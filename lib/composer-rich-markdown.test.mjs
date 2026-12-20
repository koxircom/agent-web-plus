import assert from "node:assert/strict";
import test from "node:test";
import { hasSubstantialRichFormatting, htmlToMarkdown } from "./composer-rich-markdown.ts";

const TEXT_NODE = 3;
const ELEMENT_NODE = 1;
const VOID_ELEMENTS = new Set(["area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta", "param", "source", "track", "wbr"]);

function textNode(text) {
  return { nodeType: TEXT_NODE, textContent: text };
}

function elementNode(tagName, attributes = {}, childNodes = []) {
  const normalizedAttributes = Object.fromEntries(Object.entries(attributes).map(([name, value]) => [name.toLowerCase(), value]));
  return {
    nodeType: ELEMENT_NODE,
    tagName: tagName.toUpperCase(),
    className: normalizedAttributes.class ?? "",
    childNodes,
    get textContent() {
      return childNodes.map((child) => child.textContent ?? "").join("");
    },
    getAttribute(name) {
      return normalizedAttributes[name.toLowerCase()] ?? null;
    },
    querySelector(selector) {
      const wanted = selector.toLowerCase();
      const visit = (node) => {
        for (const child of node.childNodes ?? []) {
          if (child.nodeType === ELEMENT_NODE && child.tagName.toLowerCase() === wanted) return child;
          const nested = visit(child);
          if (nested) return nested;
        }
        return null;
      };
      return visit(this);
    },
  };
}

function decodeHtmlText(text) {
  return text
    .replace(/&nbsp;/gi, "\u00a0")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'");
}

function parseFixtureHtml(html) {
  const body = elementNode("body");
  const stack = [body];
  const tokens = html.match(/<!--[\s\S]*?-->|<\/?[^>]+>|[^<]+|</g) ?? [];

  for (const token of tokens) {
    if (token.startsWith("<!--")) continue;
    if (token.startsWith("</")) {
      const tag = token.match(/^<\/\s*([a-z0-9]+)/i)?.[1]?.toLowerCase();
      if (!tag) continue;
      for (let index = stack.length - 1; index > 0; index--) {
        if (stack[index].tagName.toLowerCase() === tag) {
          stack.length = index;
          break;
        }
      }
      continue;
    }
    if (token.startsWith("<") && token.length > 1) {
      const tag = token.match(/^<\s*([a-z0-9]+)/i)?.[1];
      if (!tag) continue;
      const attributes = {};
      const attributeSource = token.slice(token.indexOf(tag) + tag.length).replace(/\/?>\s*$/, "");
      const attributePattern = /([^\s=/>]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+)))?/g;
      for (const match of attributeSource.matchAll(attributePattern)) {
        const name = match[1];
        if (name.toLowerCase() === tag.toLowerCase()) continue;
        attributes[name] = decodeHtmlText(match[2] ?? match[3] ?? match[4] ?? "");
      }
      const node = elementNode(tag, attributes);
      stack.at(-1).childNodes.push(node);
      if (!VOID_ELEMENTS.has(tag.toLowerCase()) && !/\/\s*>$/.test(token)) stack.push(node);
      continue;
    }
    stack.at(-1).childNodes.push(textNode(decodeHtmlText(token)));
  }

  return body;
}

function withDomParser(t, parse = parseFixtureHtml) {
  const previousDomParser = Object.getOwnPropertyDescriptor(globalThis, "DOMParser");
  const previousNode = Object.getOwnPropertyDescriptor(globalThis, "Node");
  globalThis.Node = { TEXT_NODE, ELEMENT_NODE };
  globalThis.DOMParser = class FixtureDOMParser {
    parseFromString(html) {
      return { body: parse(html) };
    }
  };
  t.after(() => {
    if (previousDomParser) Object.defineProperty(globalThis, "DOMParser", previousDomParser);
    else delete globalThis.DOMParser;
    if (previousNode) Object.defineProperty(globalThis, "Node", previousNode);
    else delete globalThis.Node;
  });
}

test("converts common inline formatting and links", (t) => {
  withDomParser(t);
  assert.equal(
    htmlToMarkdown('<p>Keep <strong>bold</strong>, <em>italic</em>, and <a href="https://example.test/docs">docs</a>.</p>'),
    "Keep **bold**, *italic*, and [docs](https://example.test/docs).",
  );
});

test("converts lists and fenced code while retaining plain text", (t) => {
  withDomParser(t);
  assert.equal(htmlToMarkdown("<ul><li>First</li><li>Second</li></ul>"), "- First\n- Second");
  assert.equal(
    htmlToMarkdown('<pre><code class="language-js">const answer = 42;</code></pre>'),
    "```js\nconst answer = 42;\n```",
  );
  assert.equal(htmlToMarkdown("Plain text &amp; punctuation."), "Plain text & punctuation.");
});

test("preserves image alt text and omits images without alt text", (t) => {
  withDomParser(t);
  assert.equal(htmlToMarkdown('<p>Before <img alt="diagram"> after</p>'), "Before [图片: diagram] after");
  assert.equal(htmlToMarkdown('<p>Before <img src="image.png"> after</p>'), "Before  after");
});

test("detects supported rich formatting but leaves plain text, links, and images alone", () => {
  for (const html of ["", "plain text", '<a href="https://example.test">link</a>', '<img alt="diagram">']) {
    assert.equal(hasSubstantialRichFormatting(html), false, html);
  }
  for (const html of [
    "<strong>bold</strong>",
    "<em>italic</em>",
    "<ul><li>item</li></ul>",
    "<pre><code>x</code></pre>",
    '<span style="font-weight: 700">bold</span>',
  ]) {
    assert.equal(hasSubstantialRichFormatting(html), true, html);
  }
});

test("returns empty output for missing or failing DOMParser", (t) => {
  const previousDomParser = Object.getOwnPropertyDescriptor(globalThis, "DOMParser");
  const previousNode = Object.getOwnPropertyDescriptor(globalThis, "Node");
  t.after(() => {
    if (previousDomParser) Object.defineProperty(globalThis, "DOMParser", previousDomParser);
    else delete globalThis.DOMParser;
    if (previousNode) Object.defineProperty(globalThis, "Node", previousNode);
    else delete globalThis.Node;
  });

  delete globalThis.DOMParser;
  assert.equal(htmlToMarkdown("<strong>text</strong>"), "");

  globalThis.DOMParser = class ThrowingDOMParser {
    parseFromString() {
      throw new Error("fixture parse failure");
    }
  };
  globalThis.Node = { TEXT_NODE, ELEMENT_NODE };
  assert.equal(htmlToMarkdown("<strong>text</strong>"), "");
  assert.equal(htmlToMarkdown(""), "");
});
