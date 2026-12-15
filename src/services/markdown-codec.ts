import { Marked, type Tokens } from "marked";
import { codeSourceFromBlock, mermaidSourceFromElement, renderMermaidBlock } from "./mermaid";

export interface MarkdownToEditorHtmlOptions {
  allowHtml?: boolean;
  resolveAttachmentUrl?: (id: string) => string | null;
}

export interface EditorHtmlToMarkdownOptions {
  getAttachmentIdByUrl?: (url: string) => string;
}

interface MarkdownBlock {
  text: string;
  tightGroup?: string;
}

const SAFE_IMAGE_DATA_URL = /^data:image\/(?:png|jpe?g|gif|webp|bmp);base64,/i;
const SAFE_LINK = /^(?:https?:|mailto:|tel:|#)/i;
const IMAGE_CLEAR_MARKER = "EASYN0TE_IMAGE_CLEAR_MARKER_6C4F";
const BLOCK_TAGS = new Set([
  "address", "article", "aside", "blockquote", "details", "div", "dl", "dt", "dd",
  "fieldset", "figcaption", "figure", "footer", "form", "h1", "h2", "h3", "h4",
  "h5", "h6", "header", "hr", "li", "main", "nav", "ol", "p", "pre", "section",
  "summary", "table", "ul",
]);

export function markdownToEditorHtml(markdown: string, options: MarkdownToEditorHtmlOptions = {}): string {
  const prepared = String(markdown || "")
    .replace(/\r\n?/g, "\n")
    .replace(/<!--\s*easynote:image-clear\s*-->/gi, `\n${IMAGE_CLEAR_MARKER}\n`);
  const parser = new Marked({
    gfm: true,
    breaks: false,
    async: false,
    renderer: {
      html({ text }: Tokens.HTML | Tokens.Tag) {
        return options.allowHtml ? text : escapeHtml(text);
      },
      code({ text, lang }: Tokens.Code) {
        const language = String(lang || "").trim().split(/\s+/)[0];
        if (language.toLowerCase() === "mermaid") return `${renderMermaidBlock(text, "mermaid")}\n`;
        return `<pre${language ? ` data-code-language="${escapeAttr(language)}"` : ""}>${escapeHtml(text)}</pre>\n`;
      },
      image({ href, text, title }: Tokens.Image) {
        const resolved = resolveMarkdownImage(href, options);
        if (!resolved) return text ? escapeHtml(text) : "";
        return `<img src="${escapeAttr(resolved.src)}" alt="${escapeAttr(text || "图片")}"${resolved.attachmentId ? ` data-attachment-id="${escapeAttr(resolved.attachmentId)}"` : ""}${title ? ` title="${escapeAttr(title)}"` : ""}>`;
      },
      link({ href, title, tokens }: Tokens.Link) {
        const inner = this.parser.parseInline(tokens);
        const target = String(href || "").trim();
        if (!SAFE_LINK.test(target)) return inner;
        return `<a href="${escapeAttr(target)}"${title ? ` title="${escapeAttr(title)}"` : ""}>${inner}</a>`;
      },
    },
  });
  const template = document.createElement("template");
  template.innerHTML = parser.parse(prepared, { async: false }) as string;
  const root = template.content;
  applyImageLayoutMetadata(root);
  applyImageClearMarkers(root);
  normalizeEditorDom(root);
  return template.innerHTML;
}

export function normalizeEditorDom(root: ParentNode): void {
  const ownerDocument = root.ownerDocument || document;

  root.querySelectorAll("pre > code").forEach((code) => {
    const pre = code.parentElement;
    if (!pre) return;
    const languageClass = [...code.classList].find((name) => name.startsWith("language-"));
    if (languageClass && !pre.dataset.codeLanguage) pre.dataset.codeLanguage = languageClass.slice("language-".length);
    if (pre.children.length === 1 && pre.firstElementChild === code) pre.textContent = code.textContent || "";
  });

  root.querySelectorAll("input").forEach((input) => {
    if (String(input.getAttribute("type") || "").toLowerCase() !== "checkbox") return;
    input.setAttribute("type", "checkbox");
    input.removeAttribute("disabled");
    input.setAttribute("contenteditable", "false");
    if (input.checked) input.setAttribute("checked", "");
    else input.removeAttribute("checked");
  });
  root.querySelectorAll("li").forEach((item) => {
    const checkbox = [...item.querySelectorAll<HTMLInputElement>("input[type='checkbox']")].find((input) => input.closest("li") === item);
    if (!checkbox) return;
    item.classList.add("task-list-item");
    const list = item.closest("ul,ol");
    if (list) list.classList.add("task-list");
  });

  root.querySelectorAll("table").forEach((table) => {
    if (table.parentElement?.classList.contains("table-scroll")) return;
    const wrapper = ownerDocument.createElement("div");
    wrapper.className = "table-scroll";
    table.replaceWith(wrapper);
    wrapper.append(table);
  });
}

export function editorHtmlToMarkdown(html: string, options: EditorHtmlToMarkdownOptions = {}): string {
  const root = document.createElement("div");
  root.innerHTML = html || "";
  normalizeEditorDom(root);
  return serializeContainer(root, options);
}

function serializeContainer(container: ParentNode, options: EditorHtmlToMarkdownOptions): string {
  const blocks: MarkdownBlock[] = [];
  let inlineBuffer = "";

  const appendBlock = (text: string, tightGroup?: string) => {
    const normalized = text.replace(/[ \t]+$/gm, "").replace(/\s+$/, "");
    if (!normalized) return;
    blocks.push({ text: normalized, tightGroup });
  };
  const flushInline = () => {
    if (!inlineBuffer.trim()) {
      inlineBuffer = "";
      return;
    }
    appendBlock(inlineBuffer.trim());
    inlineBuffer = "";
  };

  for (const node of [...container.childNodes]) {
    if (node.nodeType === Node.TEXT_NODE) {
      const text = node.textContent || "";
      if (!text.trim()) {
        if (inlineBuffer && /\S/.test(inlineBuffer)) inlineBuffer += " ";
      } else {
        inlineBuffer += text;
      }
      continue;
    }
    if (node.nodeType !== Node.ELEMENT_NODE) continue;
    const element = node as HTMLElement;
    if (element.matches("input[type='checkbox']")) continue;
    if (element.classList.contains("check-item")) {
      flushInline();
      appendBlock(serializeCheckItem(element, options), "check");
      continue;
    }
    if (!BLOCK_TAGS.has(element.tagName.toLowerCase())) {
      inlineBuffer += serializeInline(element, options);
      continue;
    }
    flushInline();
    const serialized = serializeBlock(element, options);
    const clearPrefix = element.dataset.imageClear === "true" ? "<!-- easynote:image-clear -->\n" : "";
    appendBlock(`${clearPrefix}${serialized}`);
  }
  flushInline();

  let output = "";
  for (let index = 0; index < blocks.length; index += 1) {
    const block = blocks[index];
    if (!output) output = block.text;
    else if (block.tightGroup && blocks[index - 1]?.tightGroup === block.tightGroup) output += `\n${block.text}`;
    else output += `\n\n${block.text}`;
  }
  return output;
}

function serializeBlock(element: HTMLElement, options: EditorHtmlToMarkdownOptions): string {
  const tag = element.tagName.toLowerCase();
  if (/^h[1-6]$/.test(tag)) {
    const inner = serializeInlineChildren(element, options).trim();
    return inner ? `${"#".repeat(Number(tag.slice(1)))} ${inner}` : "";
  }
  if (tag === "p") return serializeInlineChildren(element, options).trim();
  if (tag === "hr") return "---";
  if (tag === "blockquote") {
    const inner = serializeContainer(element, options);
    if (!inner) return "";
    return inner.split("\n").map((line) => line ? `> ${line}` : ">").join("\n");
  }
  if (tag === "pre") return serializeCodeBlock(element);
  if (tag === "ul" || tag === "ol") return serializeList(element, options);
  if (tag === "table") return serializeTable(element, options);
  if (tag === "div") {
    if (element.classList.contains("mermaid-diagram")) {
      const source = mermaidSourceFromElement(element) || element.textContent || "";
      return fencedCode(source.trim(), "mermaid");
    }
    if (element.classList.contains("table-scroll")) {
      const table = element.querySelector(":scope > table") || element.querySelector("table");
      return table ? serializeTable(table as HTMLElement, options) : "";
    }
    if (element.classList.contains("check-item")) return serializeCheckItem(element, options);
    if (element.querySelector("h1,h2,h3,h4,h5,h6,p,blockquote,pre,ul,ol,table,hr")) return serializeContainer(element, options);
    return serializeInlineChildren(element, options).trim();
  }
  if (["section", "article", "main", "header", "footer", "aside", "nav", "figure", "details"].includes(tag)) {
    return serializeContainer(element, options);
  }
  if (tag === "li") return serializeInlineChildren(element, options).trim();
  return serializeInlineChildren(element, options).trim();
}

function serializeCodeBlock(element: HTMLElement): string {
  const code = element.querySelector(":scope > code");
  const language = element.dataset.codeLanguage
    || [...(code?.classList || [])].find((name) => name.startsWith("language-"))?.slice("language-".length)
    || "";
  const source = (codeSourceFromBlock(element) || element.textContent || "").replace(/\r\n?/g, "\n").replace(/\n$/, "");
  return fencedCode(source, language);
}

function fencedCode(source: string, language = ""): string {
  const longestFence = Math.max(0, ...(source.match(/`+/g) || []).map((run) => run.length));
  const fence = "`".repeat(Math.max(3, longestFence + 1));
  return `${fence}${language}\n${source}\n${fence}`;
}

function serializeList(list: HTMLElement, options: EditorHtmlToMarkdownOptions): string {
  const ordered = list.tagName.toLowerCase() === "ol";
  const start = ordered ? Math.max(1, Number(list.getAttribute("start")) || 1) : 1;
  const lines: string[] = [];
  const items = [...list.children].filter((child) => child.tagName.toLowerCase() === "li");
  items.forEach((item, index) => {
    const checkbox = [...item.querySelectorAll<HTMLInputElement>("input[type='checkbox']")].find((input) => input.closest("li") === item);
    const nestedLists = [...item.children].filter((child) => child.matches("ul,ol"));
    let content = "";
    for (const child of [...item.childNodes]) {
      if (child.nodeType === Node.TEXT_NODE) {
        content += child.textContent || "";
      } else if (child.nodeType === Node.ELEMENT_NODE) {
        const childElement = child as HTMLElement;
        if (childElement.matches("input[type='checkbox']") || childElement.matches("ul,ol")) continue;
        content += serializeInline(childElement, options);
      }
    }
    const marker = checkbox
      ? `- [${checkbox.checked ? "x" : " "}]`
      : ordered ? `${start + index}.` : "-";
    lines.push(`${marker} ${collapseInlineWhitespace(content)}`.trimEnd());
    for (const nested of nestedLists) {
      const nestedLines = serializeList(nested as HTMLElement, options).split("\n");
      const indent = " ".repeat(marker.length + 1);
      for (const nestedLine of nestedLines) lines.push(`${indent}${nestedLine}`);
    }
  });
  return lines.join("\n");
}

function serializeCheckItem(element: HTMLElement, options: EditorHtmlToMarkdownOptions): string {
  const checkbox = element.querySelector<HTMLInputElement>("input[type='checkbox']");
  const content = serializeInlineChildren(element, options).trim();
  return `- [${checkbox?.checked ? "x" : " "}]${content ? ` ${content}` : ""}`;
}

function serializeTable(table: HTMLElement, options: EditorHtmlToMarkdownOptions): string {
  const rows = [...table.querySelectorAll("tr")].filter((row) => row.closest("table") === table);
  if (!rows.length) return "";
  const matrix = rows.map((row) => [...row.children]
    .filter((cell) => cell.matches("th,td"))
    .map((cell) => serializeTableCell(cell as HTMLElement, options)));
  const width = Math.max(0, ...matrix.map((row) => row.length));
  if (!width) return "";
  const normalizeRow = (row: string[]) => Array.from({ length: width }, (_, index) => row[index] || "");
  const headerCells = [...rows[0].children].filter((cell) => cell.matches("th,td"));
  const alignments = Array.from({ length: width }, (_, index) => cellAlignment(headerCells[index]));
  const header = normalizeRow(matrix[0]);
  const divider = alignments.map((alignment) => alignment === "center" ? ":---:" : alignment === "right" ? "---:" : alignment === "left" ? ":---" : "---");
  const formatRow = (cells: string[]) => `| ${cells.join(" | ")} |`;
  return [
    formatRow(header),
    formatRow(divider),
    ...matrix.slice(1).map((row) => formatRow(normalizeRow(row))),
  ].join("\n");
}

function serializeTableCell(cell: HTMLElement, options: EditorHtmlToMarkdownOptions): string {
  const parts: string[] = [];
  for (const child of [...cell.childNodes]) {
    if (child.nodeType === Node.TEXT_NODE) {
      const text = (child.textContent || "").trim();
      if (text) parts.push(text);
      continue;
    }
    if (child.nodeType !== Node.ELEMENT_NODE) continue;
    const element = child as HTMLElement;
    if (element.matches("p,div")) {
      const paragraphs = [...element.querySelectorAll(":scope > p,:scope > div")].length ? [...element.children] : [element];
      for (const paragraph of paragraphs) {
        const text = serializeInline(paragraph as HTMLElement, options, true).trim();
        if (text) parts.push(text);
      }
    } else if (element.matches("ul,ol")) {
      for (const item of [...element.children]) {
        const text = serializeInline(item as HTMLElement, options, true).trim();
        if (text) parts.push(text);
      }
    } else {
      const text = serializeInline(element, options, true).trim();
      if (text) parts.push(text);
    }
  }
  return parts.join("<br>").replace(/\r?\n/g, "<br>").replace(/\|/g, "\\|");
}

function cellAlignment(cell: Element | undefined): "left" | "center" | "right" | "" {
  if (!cell) return "";
  const attr = (cell.getAttribute("align") || (cell as HTMLElement).style?.textAlign || "").toLowerCase();
  return attr === "left" || attr === "center" || attr === "right" ? attr : "";
}

function serializeInlineChildren(element: Node, options: EditorHtmlToMarkdownOptions, forTable = false): string {
  return [...element.childNodes].map((child) => serializeInline(child, options, forTable)).join("");
}

function serializeInline(node: Node, options: EditorHtmlToMarkdownOptions, forTable = false): string {
  if (node.nodeType === Node.TEXT_NODE) return (node.textContent || "").replace(/\u00a0/g, " ");
  if (node.nodeType !== Node.ELEMENT_NODE) return "";
  const element = node as HTMLElement;
  const tag = element.tagName.toLowerCase();
  if (tag === "br") return forTable ? "<br>" : "  \n";
  if (element.matches("input[type='checkbox']")) return "";
  const inner = serializeInlineChildren(element, options, forTable);
  if (tag === "strong" || tag === "b") return wrapInline(inner, "**");
  if (tag === "em" || tag === "i") return wrapInline(inner, "*");
  if (tag === "del" || tag === "s" || tag === "strike") return wrapInline(inner, "~~");
  if (tag === "code") return inlineCode(inner.replace(/\r?\n/g, " "));
  if (tag === "a") {
    const href = (element.getAttribute("href") || "").trim();
    return href ? `[${inner}](${href})` : inner;
  }
  if (tag === "img") return serializeImage(element, options);
  if (tag === "p" || tag === "div") return forTable ? inner.replace(/\s+/g, " ").trim() : inner;
  return inner;
}

function serializeImage(image: HTMLElement, options: EditorHtmlToMarkdownOptions): string {
  const src = image.getAttribute("src") || "";
  const attachmentId = image.dataset.attachmentId || options.getAttachmentIdByUrl?.(src) || "";
  const target = attachmentId ? `easynote-attachment:${attachmentId}` : src;
  const alt = (image.getAttribute("alt") || "图片").replace(/\\/g, "\\\\").replace(/\]/g, "\\]").replace(/[\r\n]+/g, " ");
  if (!target) return alt;
  const metadata: string[] = [];
  const size = image.dataset.size;
  const align = image.dataset.align;
  const wrap = image.dataset.wrap;
  if (size) metadata.push(`size=${size}`);
  if (align) metadata.push(`align=${align}`);
  if (wrap) metadata.push(`wrap=${wrap}`);
  const width = safeLayoutValue(image.style.width);
  const height = safeLayoutValue(image.style.height);
  const left = safeLayoutValue(image.style.marginLeft);
  const right = safeLayoutValue(image.style.marginRight);
  if (width) metadata.push(`width=${width}`);
  if (height) metadata.push(`height=${height}`);
  if (left) metadata.push(`left=${left}`);
  if (right) metadata.push(`right=${right}`);
  const suffix = metadata.length ? `{${metadata.join(" ")}}` : "";
  const clearPrefix = image.dataset.imageClear === "true" ? "<!-- easynote:image-clear -->\n" : "";
  return `${clearPrefix}![${alt}](${target})${suffix}`;
}

function wrapInline(inner: string, marker: string): string {
  const match = inner.match(/^(\s*)([\s\S]*?)(\s*)$/);
  if (!match?.[2]) return inner;
  return `${match[1]}${marker}${match[2]}${marker}${match[3]}`;
}

function inlineCode(value: string): string {
  const longestRun = Math.max(0, ...(value.match(/`+/g) || []).map((run) => run.length));
  const fence = "`".repeat(longestRun + 1);
  const padding = value.startsWith("`") || value.endsWith("`") ? " " : "";
  return `${fence}${padding}${value}${padding}${fence}`;
}

function resolveMarkdownImage(href: string, options: MarkdownToEditorHtmlOptions): { src: string; attachmentId?: string } | null {
  const target = String(href || "").trim();
  if (!target) return null;
  if (target.startsWith("easynote-attachment:")) {
    const id = target.slice("easynote-attachment:".length);
    if (!/^[\w.-]+$/.test(id)) return null;
    const src = options.resolveAttachmentUrl?.(id);
    return src ? { src, attachmentId: id } : null;
  }
  if (/^https?:\/\//i.test(target) || /^blob:/i.test(target) || SAFE_IMAGE_DATA_URL.test(target)) return { src: target };
  return null;
}

function applyImageLayoutMetadata(root: ParentNode): void {
  root.querySelectorAll("img").forEach((image) => {
    const metadata: Record<string, string> = {};
    const next = image.nextSibling;
    if (next?.nodeType === Node.TEXT_NODE) {
      const text = next.textContent || "";
      const match = text.match(/^\s*\{([^}\n]*)\}/);
      if (match) {
        for (const part of match[1].trim().split(/\s+/)) {
          const separator = part.indexOf("=");
          if (separator > 0) metadata[part.slice(0, separator)] = part.slice(separator + 1);
        }
        next.textContent = text.slice(match[0].length);
        if (!next.textContent?.trim()) next.remove();
      }
    }
    if (!["small", "medium", "large", "full", "custom"].includes(image.dataset.size || "")) {
      image.dataset.size = ["small", "medium", "large", "full", "custom"].includes(metadata.size) ? metadata.size : "large";
    }
    if (!["left", "center", "right", "free"].includes(image.dataset.align || "")) {
      image.dataset.align = ["left", "center", "right", "free"].includes(metadata.align) ? metadata.align : "center";
    }
    if (!["below", "side"].includes(image.dataset.wrap || "")) {
      image.dataset.wrap = metadata.wrap === "side" ? "side" : "below";
    }
    const width = safeLayoutValue(metadata.width);
    const height = safeLayoutValue(metadata.height);
    const left = safeLayoutValue(metadata.left);
    const right = safeLayoutValue(metadata.right);
    if (width) image.style.width = width;
    if (height) image.style.height = height;
    if (left) image.style.marginLeft = left;
    if (right) image.style.marginRight = right;
  });
}

function applyImageClearMarkers(root: ParentNode): void {
  const textNodes: Text[] = [];
  const walker = root.ownerDocument?.createTreeWalker(root, NodeFilter.SHOW_TEXT) || document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  while (walker.nextNode()) {
    if ((walker.currentNode.textContent || "").includes(IMAGE_CLEAR_MARKER)) textNodes.push(walker.currentNode as Text);
  }
  for (const node of textNodes) {
    const parent = node.parentElement;
    const next = nextElementAfter(node, root);
    if (next) next.setAttribute("data-image-clear", "true");
    node.textContent = (node.textContent || "").replace(IMAGE_CLEAR_MARKER, "").trim();
    if (!node.textContent) node.remove();
    if (parent && parent !== root && !parent.textContent?.trim() && !parent.querySelector("img,table,hr")) parent.remove();
  }
}

function nextElementAfter(node: Node, root: ParentNode): Element | null {
  let current: Node | null = node;
  while (current && current !== root) {
    let sibling = current.nextSibling;
    while (sibling && sibling.nodeType !== Node.ELEMENT_NODE) sibling = sibling.nextSibling;
    if (sibling) return sibling as Element;
    current = current.parentNode;
  }
  return null;
}

function safeLayoutValue(value: string | undefined | null): string {
  const match = String(value || "").trim().match(/^(\d+(?:\.\d+)?)(%|px)$/);
  if (!match) return "";
  const amount = Number(match[1]);
  if (!Number.isFinite(amount) || amount < 0 || (match[2] === "%" ? amount > 100 : amount > 5000)) return "";
  return `${amount}${match[2]}`;
}

function collapseInlineWhitespace(value: string): string {
  return value.replace(/\s+/g, " ").trim();
}

function escapeHtml(value: string): string {
  return String(value ?? "").replace(/[&<>"']/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[char] || char));
}

function escapeAttr(value: string): string {
  return escapeHtml(value).replace(/`/g, "&#96;");
}
