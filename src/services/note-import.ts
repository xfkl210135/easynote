import DOMPurify from "dompurify";
import { Marked, type Tokens } from "marked";
import { renderMermaidBlock } from "./mermaid";

export type NoteImportFormat = "markdown" | "text" | "html" | "rtf" | "docx" | "odt";
export type NoteImportCandidateFormat = NoteImportFormat | "doc";

export interface ImportedNoteDocument {
  title: string;
  html: string;
  categoryName: string;
  tags: string[];
  favorite: boolean;
  sourceName: string;
  format: NoteImportFormat;
}

export interface NoteImportOptions {
  resolveAttachmentUrl?: (id: string) => string | null;
}

export const NOTE_IMPORT_ACCEPT = ".md,.markdown,.mdown,.mkd,.mkdn,.txt,.text,.html,.htm,.xhtml,.rtf,.doc,.docx,.odt";
export const MAX_NOTE_IMPORT_BYTES = 25 * 1024 * 1024;
const MAX_IMPORT_IMAGE_BYTES = 12 * 1024 * 1024;
const MAX_ARCHIVE_UNCOMPRESSED_BYTES = 96 * 1024 * 1024;
const MAX_XML_BYTES = 32 * 1024 * 1024;

const EXTENSION_FORMATS: Record<string, NoteImportCandidateFormat> = {
  md: "markdown",
  markdown: "markdown",
  mdown: "markdown",
  mkd: "markdown",
  mkdn: "markdown",
  txt: "text",
  text: "text",
  html: "html",
  htm: "html",
  xhtml: "html",
  rtf: "rtf",
  doc: "doc",
  docx: "docx",
  odt: "odt",
};

const ALLOWED_TAGS = [
  "a", "b", "blockquote", "br", "code", "col", "colgroup", "del", "div", "em",
  "h1", "h2", "h3", "h4", "h5", "h6", "hr", "i", "img", "input", "li", "mark",
  "ol", "p", "pre", "s", "span", "strike", "strong", "sub", "sup", "table",
  "tbody", "td", "tfoot", "th", "thead", "tr", "u", "ul",
];

const ALLOWED_ATTR = [
  "align", "alt", "checked", "class", "colspan", "contenteditable", "disabled",
  "data-align", "data-attachment-id", "data-code-language", "data-image-clear", "data-mermaid-source", "data-size", "data-wrap",
  "href", "rowspan", "span", "src", "start", "title", "type",
];

const ALLOWED_DATA_ATTRS = new Set([
  "data-align",
  "data-attachment-id",
  "data-code-language",
  "data-image-clear",
  "data-mermaid-source",
  "data-size",
  "data-wrap",
]);

const ALLOWED_CLASSES = new Set(["check-item", "mermaid-diagram", "mermaid-error", "mermaid-source"]);
const SAFE_IMAGE_DATA_URL = /^data:image\/(?:png|jpe?g|gif|webp|bmp);base64,/i;
const SAFE_LINK = /^(?:https?:|mailto:|tel:|#)/i;

const WORD_NS = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
const OFFICE_REL_NS = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const DRAWING_NS = "http://schemas.openxmlformats.org/drawingml/2006/main";
const VML_NS = "urn:schemas-microsoft-com:vml";
const ODT_OFFICE_NS = "urn:oasis:names:tc:opendocument:xmlns:office:1.0";
const ODT_TEXT_NS = "urn:oasis:names:tc:opendocument:xmlns:text:1.0";
const ODT_STYLE_NS = "urn:oasis:names:tc:opendocument:xmlns:style:1.0";
const ODT_TABLE_NS = "urn:oasis:names:tc:opendocument:xmlns:table:1.0";
const ODT_XLINK_NS = "http://www.w3.org/1999/xlink";
const ODT_FO_NS = "urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0";
const ODT_DRAW_NS = "urn:oasis:names:tc:opendocument:xmlns:drawing:1.0";
const DC_NS = "http://purl.org/dc/elements/1.1/";

export function getNoteImportFormat(fileName: string): NoteImportCandidateFormat | null {
  const extension = String(fileName || "").split(".").pop()?.toLowerCase() || "";
  return EXTENSION_FORMATS[extension] || null;
}

export function isJsonBackupFile(fileName: string): boolean {
  return /\.json$/i.test(String(fileName || ""));
}

export function isSupportedNoteImportFile(fileName: string): boolean {
  return Boolean(getNoteImportFormat(fileName));
}

export async function parseNoteImportFile(file: File, options: NoteImportOptions = {}): Promise<ImportedNoteDocument> {
  const format = getNoteImportFormat(file.name);
  if (!format) throw new Error("不支持该文件格式");
  if (file.size > MAX_NOTE_IMPORT_BYTES) throw new Error("文件超过 25 MB 限制");

  const bytes = await readFileBytes(file);
  if (format === "docx") return parseDocx(bytes, file.name);
  if (format === "odt") return parseOdt(bytes, file.name);
  if (format === "rtf" || (format === "doc" && startsWithAscii(bytes, "{\\rtf"))) {
    return {
      title: fileNameWithoutExtension(file.name),
      html: sanitizeNoteHtml(textToHtml(rtfToPlainText(bytes))),
      categoryName: "",
      tags: [],
      favorite: false,
      sourceName: file.name,
      format: "rtf",
    };
  }
  if (format === "doc") throw new Error("暂不支持旧版二进制 .doc，请在 Word 中另存为 .docx 或 RTF 后再导入");

  const raw = decodeTextBytes(bytes, format === "html");
  if (format === "markdown") return parseMarkdown(raw, file.name, options);
  if (format === "text") {
    return {
      title: fileNameWithoutExtension(file.name),
      html: sanitizeNoteHtml(textToHtml(raw)),
      categoryName: "",
      tags: [],
      favorite: false,
      sourceName: file.name,
      format,
    };
  }
  return parseHtml(raw, file.name);
}

function parseMarkdown(raw: string, fileName: string, options: NoteImportOptions): ImportedNoteDocument {
  const normalized = stripBom(raw).replace(/\r\n?/g, "\n");
  const { metadata, body } = splitFrontMatter(normalized);
  const heading = firstMarkdownHeading(body);
  const title = metadataValue(metadata, ["title", "标题"]) || heading || fileNameWithoutExtension(fileName);
  const categoryName = metadataValue(metadata, ["category", "folder", "分类", "文件夹"]);
  const tags = parseTags(metadataValue(metadata, ["tags", "tag", "标签"], true));
  const favorite = parseBoolean(metadataValue(metadata, ["favorite", "收藏"]));
  const html = convertMarkdownToHtml(body, options);
  return { title, html, categoryName, tags, favorite, sourceName: fileName, format: "markdown" };
}

function convertMarkdownToHtml(markdown: string, options: NoteImportOptions): string {
  const prepared = stripEasyNoteImageMetadata(markdown);
  const parser = new Marked({
    gfm: true,
    breaks: false,
    async: false,
    renderer: {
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
    },
  });
  const html = parser.parse(prepared) as string;
  return sanitizeNoteHtml(html);
}

function resolveMarkdownImage(href: string, options: NoteImportOptions): { src: string; attachmentId?: string } | null {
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

function stripEasyNoteImageMetadata(markdown: string): string {
  return markdown.replace(/(!\[[^\]]*\]\([^)]+\))\{(?:size|align|wrap|width|height|left|right)=[^}\n]*\}/g, "$1");
}

function parseHtml(raw: string, fileName: string): ImportedNoteDocument {
  const document = new DOMParser().parseFromString(stripBom(raw), "text/html");
  document.querySelectorAll("script,style,noscript,template").forEach((node) => node.remove());
  const heading = document.querySelector("h1")?.textContent?.trim() || "";
  return {
    title: document.title.trim() || heading || fileNameWithoutExtension(fileName),
    html: sanitizeNoteHtml(document.body.innerHTML),
    categoryName: "",
    tags: [],
    favorite: false,
    sourceName: fileName,
    format: "html",
  };
}

export function sanitizeNoteHtml(rawHtml: string): string {
  const sourceTemplate = document.createElement("template");
  sourceTemplate.innerHTML = rawHtml || "";
  const mermaidSources: Array<string | null> = [];
  sourceTemplate.content.querySelectorAll(".mermaid-diagram").forEach((element) => {
    const source = element.getAttribute("data-mermaid-source");
    mermaidSources.push(source);
    if (source !== null) element.removeAttribute("data-mermaid-source");
  });
  const cleaned = DOMPurify.sanitize(sourceTemplate.innerHTML, {
    ALLOWED_TAGS,
    ALLOWED_ATTR,
    ALLOW_DATA_ATTR: true,
    ALLOW_ARIA_ATTR: false,
    ADD_DATA_URI_TAGS: ["img"],
    ALLOWED_URI_REGEXP: /^(?:(?:(?:f|ht)tps?|mailto|tel|callto|sms|cid|xmpp|blob):|[^a-z]|[a-z+.-]+(?:[^a-z+.-:]|$))/i,
    FORBID_TAGS: ["script", "style", "iframe", "object", "embed", "form", "button", "textarea", "select", "option", "link", "meta", "base", "video", "audio", "svg", "math"],
  }) as string;
  const template = document.createElement("template");
  template.innerHTML = cleaned;
  const root = template.content;

  root.querySelectorAll("*").forEach((element) => {
    [...element.attributes].forEach((attribute) => {
      if (attribute.name.startsWith("data-") && !ALLOWED_DATA_ATTRS.has(attribute.name)) element.removeAttribute(attribute.name);
    });
  });
  root.querySelectorAll("[class]").forEach((element) => {
    const kept = (element.getAttribute("class") || "").split(/\s+/).filter((name) => ALLOWED_CLASSES.has(name));
    if (kept.length) element.setAttribute("class", kept.join(" "));
    else element.removeAttribute("class");
  });
  root.querySelectorAll("[contenteditable]").forEach((element) => element.removeAttribute("contenteditable"));
  root.querySelectorAll(".mermaid-diagram").forEach((element, index) => {
    if (mermaidSources[index]) element.setAttribute("data-mermaid-source", mermaidSources[index]);
    element.setAttribute("contenteditable", "false");
  });
  root.querySelectorAll("input").forEach((input) => {
    if (String(input.getAttribute("type") || "").toLowerCase() !== "checkbox") {
      input.remove();
      return;
    }
    input.setAttribute("type", "checkbox");
    input.setAttribute("disabled", "");
    input.setAttribute("contenteditable", "false");
  });
  root.querySelectorAll("a[href]").forEach((anchor) => {
    const href = anchor.getAttribute("href") || "";
    if (SAFE_LINK.test(href)) anchor.setAttribute("rel", "noopener noreferrer");
    else anchor.removeAttribute("href");
  });
  root.querySelectorAll("img").forEach((image) => {
    const source = image.getAttribute("src") || "";
    if (!isSafeImageSource(source)) {
      const alt = image.getAttribute("alt")?.trim() || "";
      if (alt) image.replaceWith(document.createTextNode(`[图片：${alt}]`));
      else image.remove();
      return;
    }
    if (!["small", "medium", "large", "full", "custom"].includes(image.dataset.size || "")) image.dataset.size = "large";
    if (!["left", "center", "right", "free"].includes(image.dataset.align || "")) image.dataset.align = "center";
    if (!["below", "side"].includes(image.dataset.wrap || "")) image.dataset.wrap = "below";
    if (!image.getAttribute("alt")) image.setAttribute("alt", "图片");
  });
  root.querySelectorAll("table").forEach((table) => {
    if (!table.querySelector("tr")) table.remove();
    else table.querySelectorAll("th,td").forEach((cell) => { if (!cell.textContent?.trim() && !cell.querySelector("img")) cell.innerHTML = "<br>"; });
  });
  return template.innerHTML.trim() || "<p><br></p>";
}

function isSafeImageSource(source: string): boolean {
  return /^(?:https?:\/\/|blob:)/i.test(source) || SAFE_IMAGE_DATA_URL.test(source);
}

async function readFileBytes(file: File): Promise<Uint8Array> {
  if (typeof file.arrayBuffer === "function") return new Uint8Array(await file.arrayBuffer());
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(new Uint8Array(reader.result as ArrayBuffer));
    reader.onerror = () => reject(reader.error || new Error("文件读取失败"));
    reader.readAsArrayBuffer(file);
  });
}

export function textToHtml(raw: string): string {
  const normalized = stripBom(raw).replace(/\r\n?/g, "\n").trim();
  if (!normalized) return "<p><br></p>";
  const blocks = normalized.split(/\n{2,}/).map((block) => block.trim()).filter(Boolean);
  if (!blocks.length) return "<p><br></p>";
  return blocks.map((block) => `<p>${block.split("\n").map((line) => escapeHtml(line).replace(/\t/g, "&emsp;")).join("<br>")}</p>`).join("");
}

function escapeHtml(value: string): string {
  return String(value ?? "").replace(/[&<>"']/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[char] || char));
}

function escapeAttr(value: string): string {
  return escapeHtml(value).replace(/`/g, "&#96;");
}

function stripBom(value: string): string {
  return value.charCodeAt(0) === 0xfeff ? value.slice(1) : value;
}

function fileNameWithoutExtension(fileName: string): string {
  const value = String(fileName || "无标题笔记");
  const index = value.lastIndexOf(".");
  return (index > 0 ? value.slice(0, index) : value).trim() || "无标题笔记";
}

function splitFrontMatter(raw: string): { metadata: Record<string, string | string[]>; body: string } {
  const match = raw.match(/^---[ \t]*\n([\s\S]*?)\n---[ \t]*(?:\n|$)/);
  if (!match) return { metadata: {}, body: raw };
  const metadata: Record<string, string | string[]> = {};
  let listKey = "";
  for (const line of match[1].split("\n")) {
    const item = line.match(/^\s*-\s+(.+?)\s*$/);
    if (item && listKey) {
      const existing = metadata[listKey];
      metadata[listKey] = Array.isArray(existing) ? [...existing, unquoteYaml(item[1])] : [unquoteYaml(item[1])];
      continue;
    }
    const pair = line.match(/^\s*([^:#][^:]*?)\s*:\s*(.*?)\s*$/);
    if (!pair) continue;
    const key = pair[1].trim().toLowerCase();
    const value = pair[2].trim();
    if (!value) {
      metadata[key] = [];
      listKey = key;
    } else {
      metadata[key] = unquoteYaml(value);
      listKey = "";
    }
  }
  return { metadata, body: raw.slice(match[0].length).replace(/^\n+/, "") };
}

function metadataValue(metadata: Record<string, string | string[]>, keys: string[], allowList = false): string {
  for (const key of keys) {
    const value = metadata[key.toLowerCase()];
    if (Array.isArray(value)) return allowList ? value.join(", ") : value[0] || "";
    if (value) return value;
  }
  return "";
}

function unquoteYaml(value: string): string {
  const trimmed = value.trim();
  if ((trimmed.startsWith('"') && trimmed.endsWith('"')) || (trimmed.startsWith("'") && trimmed.endsWith("'"))) {
    return trimmed.slice(1, -1).replace(/\\(["'\\])/g, "$1");
  }
  return trimmed;
}

function parseTags(value: string): string[] {
  const normalized = value.trim().replace(/^\[|\]$/g, "");
  return [...new Set(normalized.split(/[,，]/).map((tag) => unquoteYaml(tag).replace(/^#/, "").trim()).filter(Boolean))];
}

function parseBoolean(value: string): boolean {
  return /^(?:true|yes|1|是|收藏)$/i.test(value.trim());
}

function firstMarkdownHeading(markdown: string): string {
  let fenced = false;
  for (const line of markdown.split("\n")) {
    if (/^\s*(```|~~~)/.test(line)) {
      fenced = !fenced;
      continue;
    }
    if (fenced) continue;
    const heading = line.match(/^#\s+(.+?)\s*#*\s*$/);
    if (heading) return heading[1].trim();
  }
  return "";
}

function decodeTextBytes(bytes: Uint8Array, sniffHtml = false): string {
  if (bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xfe) return stripBom(new TextDecoder("utf-16le").decode(bytes));
  if (bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) return stripBom(new TextDecoder("utf-16be").decode(bytes));
  if (bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) return new TextDecoder("utf-8").decode(bytes.subarray(3));
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    if (!sniffHtml) return new TextDecoder("utf-8").decode(bytes);
  }
  const prefix = new TextDecoder("latin1").decode(bytes.subarray(0, 4096));
  const charset = prefix.match(/charset\s*=\s*["']?\s*([\w-]+)/i)?.[1]?.toLowerCase() || "";
  const label = /^(?:gb2312|gbk|gb18030)$/.test(charset) ? "gb18030" : /^big5$/.test(charset) ? "big5" : "windows-1252";
  try { return stripBom(new TextDecoder(label).decode(bytes)); }
  catch { return new TextDecoder("utf-8").decode(bytes); }
}

function startsWithAscii(bytes: Uint8Array, value: string): boolean {
  if (bytes.length < value.length) return false;
  for (let index = 0; index < value.length; index += 1) if (bytes[index] !== value.charCodeAt(index)) return false;
  return true;
}

// ---------------------------------------------------------------------------
// RTF
// ---------------------------------------------------------------------------

interface RtfState {
  skip: boolean;
  atGroupStart: boolean;
  ucSkip: number;
  pendingSkip: number;
}

const RTF_SKIP_DESTINATIONS = new Set([
  "annotation", "atnid", "atnauthor", "bkmkstart", "bkmkend", "colortbl", "datastore",
  "filetbl", "fonttbl", "footer", "footerf", "footerl", "footerr", "footnote", "generator",
  "header", "headerf", "headerl", "headerr", "info", "latentstyles", "listoverridetable",
  "listtable", "object", "pict", "pgdsctbl", "revtbl", "rsidtbl", "stylesheet", "themedata",
  "xmlnstbl",
]);

function rtfToPlainText(bytes: Uint8Array): string {
  const source = new TextDecoder("latin1").decode(bytes);
  const stack: RtfState[] = [];
  let state: RtfState = { skip: false, atGroupStart: false, ucSkip: 1, pendingSkip: 0 };
  let codePage = 1252;
  let output = "";
  let byteBuffer: number[] = [];

  const flushBytes = () => {
    if (!byteBuffer.length) return;
    try { output += new TextDecoder(codePageLabel(codePage)).decode(new Uint8Array(byteBuffer)); }
    catch { output += new TextDecoder("windows-1252").decode(new Uint8Array(byteBuffer)); }
    byteBuffer = [];
  };
  const append = (value: string) => {
    if (state.skip) return;
    flushBytes();
    output += value;
  };

  for (let index = 0; index < source.length;) {
    const char = source[index];
    if (char === "{") {
      flushBytes();
      stack.push({ ...state });
      state = { ...state, atGroupStart: true, pendingSkip: 0 };
      index += 1;
      continue;
    }
    if (char === "}") {
      flushBytes();
      state = stack.pop() || { skip: false, atGroupStart: false, ucSkip: 1, pendingSkip: 0 };
      state.atGroupStart = false;
      index += 1;
      continue;
    }
    if (char === "\\") {
      if (index + 1 >= source.length) break;
      const next = source[index + 1];
      if (next === "\\" || next === "{" || next === "}") {
        if (state.pendingSkip > 0) { state.pendingSkip -= 1; state.atGroupStart = false; index += 2; continue; }
        append(next);
        state.atGroupStart = false;
        index += 2;
        continue;
      }
      if (next === "'") {
        const hex = source.slice(index + 2, index + 4);
        if (/^[0-9a-f]{2}$/i.test(hex)) {
          if (state.pendingSkip > 0) state.pendingSkip -= 1;
          else if (!state.skip) byteBuffer.push(parseInt(hex, 16));
          state.atGroupStart = false;
          index += 4;
          continue;
        }
      }
      if (next === "*") {
        state.skip = true;
        state.atGroupStart = false;
        index += 2;
        continue;
      }
      if (next === "~" || next === "-" || next === "_" || next === ":") {
        if (state.pendingSkip > 0) state.pendingSkip -= 1;
        else if (!state.skip) append(next === "~" ? " " : next === "_" ? "-" : next === ":" ? ":" : "");
        state.atGroupStart = false;
        index += 2;
        continue;
      }
      const match = source.slice(index + 1).match(/^([a-zA-Z]+)(-?\d+)? ?/);
      if (!match) { index += 2; continue; }
      const word = match[1].toLowerCase();
      const parameter = match[2] === undefined ? null : Number(match[2]);
      if (state.atGroupStart && RTF_SKIP_DESTINATIONS.has(word)) state.skip = true;
      state.atGroupStart = false;
      index += 1 + match[0].length;
      if (state.skip) continue;
      if (word === "ansicpg" && parameter !== null) codePage = parameter;
      else if (word === "uc" && parameter !== null) state.ucSkip = Math.max(0, parameter);
      else if (word === "u" && parameter !== null) {
        flushBytes();
        const codePoint = parameter < 0 ? parameter + 65536 : parameter;
        output += String.fromCharCode(codePoint);
        state.pendingSkip = state.ucSkip;
      } else if (word === "par" || word === "line" || word === "sect") append("\n");
      else if (word === "tab") append("\t");
      else if (word === "emdash") append("—");
      else if (word === "endash") append("–");
      else if (word === "bullet") append("•");
      else if (word === "lquote") append("‘");
      else if (word === "rquote") append("’");
      else if (word === "ldblquote") append("“");
      else if (word === "rdblquote") append("”");
      continue;
    }
    if (char === "\r" || char === "\n") { index += 1; continue; }
    if (state.pendingSkip > 0) {
      state.pendingSkip -= 1;
      state.atGroupStart = false;
      index += 1;
      continue;
    }
    if (!state.skip) {
      state.atGroupStart = false;
      if (char.charCodeAt(0) < 128) append(char);
      else byteBuffer.push(char.charCodeAt(0));
    }
    index += 1;
  }
  flushBytes();
  return output.replace(/\u0000/g, "").replace(/[ \t]+\n/g, "\n").replace(/\n{3,}/g, "\n\n").trim();
}

function codePageLabel(codePage: number): string {
  const labels: Record<number, string> = {
    936: "gb18030", 950: "big5", 932: "shift_jis", 949: "euc-kr", 1252: "windows-1252",
    1250: "windows-1250", 1251: "windows-1251", 1253: "windows-1253", 1254: "windows-1254",
    65001: "utf-8",
  };
  return labels[codePage] || "windows-1252";
}

// ---------------------------------------------------------------------------
// ZIP + Office XML
// ---------------------------------------------------------------------------

interface ZipEntry {
  name: string;
  flags: number;
  method: number;
  crc32: number;
  compressedSize: number;
  uncompressedSize: number;
  dataOffset: number;
}

interface ZipArchive {
  entries: Map<string, ZipEntry>;
  totalBytesRead: number;
  read(name: string, maxBytes?: number): Promise<Uint8Array | null>;
}

function openZipArchive(bytes: Uint8Array): ZipArchive {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let eocd = -1;
  const minimum = Math.max(0, bytes.length - 65557);
  for (let index = bytes.length - 22; index >= minimum; index -= 1) {
    if (view.getUint32(index, true) === 0x06054b50) { eocd = index; break; }
  }
  if (eocd < 0) throw new Error("文件不是有效的 Office 文档压缩包");
  const entryCount = view.getUint16(eocd + 10, true);
  const centralOffset = view.getUint32(eocd + 16, true);
  if (entryCount === 0xffff || centralOffset === 0xffffffff) throw new Error("暂不支持 ZIP64 文档");
  const entries = new Map<string, ZipEntry>();
  let offset = centralOffset;
  for (let index = 0; index < entryCount; index += 1) {
    if (offset + 46 > bytes.length || view.getUint32(offset, true) !== 0x02014b50) throw new Error("Office 文档目录损坏");
    const flags = view.getUint16(offset + 8, true);
    const method = view.getUint16(offset + 10, true);
    const crc32 = view.getUint32(offset + 16, true);
    const compressedSize = view.getUint32(offset + 20, true);
    const uncompressedSize = view.getUint32(offset + 24, true);
    const nameLength = view.getUint16(offset + 28, true);
    const extraLength = view.getUint16(offset + 30, true);
    const commentLength = view.getUint16(offset + 32, true);
    const localOffset = view.getUint32(offset + 42, true);
    const nameBytes = bytes.subarray(offset + 46, offset + 46 + nameLength);
    const name = new TextDecoder(flags & 0x800 ? "utf-8" : "utf-8").decode(nameBytes).replace(/\\/g, "/");
    if (uncompressedSize > MAX_XML_BYTES && /\.xml$/i.test(name)) throw new Error("Office 文档 XML 体积过大");
    if (localOffset + 30 <= bytes.length && view.getUint32(localOffset, true) === 0x04034b50) {
      const localNameLength = view.getUint16(localOffset + 26, true);
      const localExtraLength = view.getUint16(localOffset + 28, true);
      entries.set(name, {
        name, flags, method, crc32, compressedSize, uncompressedSize,
        dataOffset: localOffset + 30 + localNameLength + localExtraLength,
      });
    }
    offset += 46 + nameLength + extraLength + commentLength;
  }
  const archive: ZipArchive = {
    entries,
    totalBytesRead: 0,
    async read(name: string, maxBytes = MAX_XML_BYTES) {
      const entry = entries.get(name);
      if (!entry) return null;
      if (entry.uncompressedSize > maxBytes) throw new Error(`${name} 体积过大`);
      if (archive.totalBytesRead + entry.uncompressedSize > MAX_ARCHIVE_UNCOMPRESSED_BYTES) throw new Error("文档解压后的内容过大");
      if (entry.dataOffset + entry.compressedSize > bytes.length) throw new Error("Office 文档内容不完整");
      const compressed = bytes.subarray(entry.dataOffset, entry.dataOffset + entry.compressedSize);
      let output: Uint8Array;
      if (entry.method === 0) output = new Uint8Array(compressed);
      else if (entry.method === 8) output = await inflateZipEntry(compressed);
      else throw new Error(`不支持的 Office 压缩方式：${entry.method}`);
      if (output.length !== entry.uncompressedSize) throw new Error("Office 文档解压长度校验失败");
      if (crc32(output) !== entry.crc32) throw new Error("Office 文档内容校验失败");
      archive.totalBytesRead += output.length;
      return output;
    },
  };
  return archive;
}

async function inflateZipEntry(compressed: Uint8Array): Promise<Uint8Array> {
  if (typeof DecompressionStream === "undefined") throw new Error("当前浏览器不支持解压 Office 文档，请升级浏览器后重试");
  try {
    const decompressor = new DecompressionStream("deflate-raw");
    const writer = decompressor.writable.getWriter();
    const writePromise = (async () => {
      await writer.write(compressed);
      await writer.close();
    })();
    const reader = decompressor.readable.getReader();
    const chunks: Uint8Array[] = [];
    let total = 0;
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value) {
        chunks.push(value);
        total += value.length;
      }
    }
    await writePromise;
    const output = new Uint8Array(total);
    let offset = 0;
    for (const chunk of chunks) {
      output.set(chunk, offset);
      offset += chunk.length;
    }
    return output;
  } catch {
    throw new Error("Office 文档解压失败");
  }
}

let crcTable: Uint32Array | null = null;
function crc32(bytes: Uint8Array): number {
  if (!crcTable) {
    crcTable = new Uint32Array(256);
    for (let index = 0; index < 256; index += 1) {
      let value = index;
      for (let bit = 0; bit < 8; bit += 1) value = value & 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1;
      crcTable[index] = value >>> 0;
    }
  }
  let value = 0xffffffff;
  for (const byte of bytes) value = crcTable[(value ^ byte) & 0xff] ^ (value >>> 8);
  return (value ^ 0xffffffff) >>> 0;
}

function parseXml(bytes: Uint8Array | null, label: string): Document {
  if (!bytes) throw new Error(`文档缺少 ${label}`);
  const text = new TextDecoder("utf-8").decode(bytes).replace(/^\uFEFF/, "");
  const document = new DOMParser().parseFromString(text, "application/xml");
  if (document.getElementsByTagName("parsererror").length) throw new Error(`${label} XML 解析失败`);
  return document;
}

function byLocalName(root: ParentNode, localName: string): Element[] {
  if ("getElementsByTagNameNS" in root) return [...(root as Document | Element).getElementsByTagNameNS("*", localName)];
  return [...root.querySelectorAll("*")].filter((element) => element.localName === localName);
}

function directChild(element: Element | null | undefined, localName: string): Element | null {
  if (!element) return null;
  return [...element.children].find((child) => child.localName === localName) || null;
}

function directChildren(element: Element | null | undefined, localName: string): Element[] {
  if (!element) return [];
  return [...element.children].filter((child) => child.localName === localName);
}

function attrNS(element: Element | null | undefined, namespace: string, localName: string, fallback = ""): string {
  if (!element) return fallback;
  return element.getAttributeNS(namespace, localName) || element.getAttribute(`${element.prefix ? `${element.prefix}:` : ""}${localName}`) || fallback;
}

function attrByLocalName(element: Element | null | undefined, localName: string, fallback = ""): string {
  if (!element) return fallback;
  for (const attribute of [...element.attributes]) if (attribute.localName === localName || attribute.name === localName) return attribute.value;
  return fallback;
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = "";
  const chunkSize = 0x8000;
  for (let index = 0; index < bytes.length; index += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(index, index + chunkSize));
  }
  return btoa(binary);
}

function imageMimeType(name: string): string {
  const extension = name.split(".").pop()?.toLowerCase() || "";
  const types: Record<string, string> = {
    png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", gif: "image/gif",
    webp: "image/webp", bmp: "image/bmp",
  };
  return types[extension] || "";
}

function resolveArchivePath(baseDirectory: string, target: string): string {
  if (/^[a-z][a-z0-9+.-]*:/i.test(target)) return target;
  const parts = `${target.startsWith("/") ? "" : `${baseDirectory}/`}${target.replace(/^\/+/, "")}`.split("/");
  const resolved: string[] = [];
  for (const part of parts) {
    if (!part || part === ".") continue;
    if (part === "..") resolved.pop();
    else resolved.push(part);
  }
  return resolved.join("/");
}

interface OfficeRelationship {
  id: string;
  type: string;
  target: string;
  external: boolean;
}

function parseRelationships(bytes: Uint8Array | null, baseDirectory: string): Map<string, OfficeRelationship> {
  const map = new Map<string, OfficeRelationship>();
  if (!bytes) return map;
  const document = parseXml(bytes, "relationships");
  for (const relationship of byLocalName(document, "Relationship")) {
    const id = attrByLocalName(relationship, "Id");
    const type = attrByLocalName(relationship, "Type");
    const target = attrByLocalName(relationship, "Target");
    const external = attrByLocalName(relationship, "TargetMode").toLowerCase() === "external";
    if (id && target) map.set(id, { id, type, target: external ? target : resolveArchivePath(baseDirectory, target), external });
  }
  return map;
}

async function officeImageForRelationship(archive: ZipArchive, relationship: OfficeRelationship): Promise<string> {
  if (!relationship.type.endsWith("/image")) return "";
  if (relationship.external) return /^https?:\/\//i.test(relationship.target) ? relationship.target : "";
  const mimeType = imageMimeType(relationship.target);
  if (!mimeType) return "";
  const bytes = await archive.read(relationship.target, MAX_IMPORT_IMAGE_BYTES);
  if (!bytes?.length) return "";
  return `data:${mimeType};base64,${bytesToBase64(bytes)}`;
}

// ---------------------------------------------------------------------------
// DOCX
// ---------------------------------------------------------------------------

interface WordStyleInfo {
  name: string;
  basedOn: string;
  outlineLevel: number | null;
}

interface DocxContext {
  styles: Map<string, WordStyleInfo>;
  imageByRel: Map<string, string>;
  numbering: Map<string, boolean>;
}

async function parseDocx(bytes: Uint8Array, fileName: string): Promise<ImportedNoteDocument> {
  const archive = openZipArchive(bytes);
  const documentBytes = await archive.read("word/document.xml");
  if (!documentBytes) throw new Error("DOCX 文件缺少正文");
  const document = parseXml(documentBytes, "word/document.xml");
  const relationships = parseRelationships(await archive.read("word/_rels/document.xml.rels"), "word");
  const styles = parseWordStyles(await archive.read("word/styles.xml"));
  const numbering = parseWordNumbering(await archive.read("word/numbering.xml"));
  const imageByRel = new Map<string, string>();
  for (const relationship of relationships.values()) {
    if (!relationship.type.endsWith("/image")) continue;
    const source = await officeImageForRelationship(archive, relationship);
    if (source) imageByRel.set(relationship.id, source);
  }
  const context: DocxContext = { styles, imageByRel, numbering };
  const body = byLocalName(document, "body")[0];
  if (!body) throw new Error("DOCX 文件没有可导入的正文");
  const score = { titleText: "", headingText: "" };
  const html = sanitizeNoteHtml(renderWordBlocks(body, context, relationships, score));
  if (!html || html === "<p><br></p>") throw new Error("DOCX 文件没有可导入的正文");
  const coreTitle = await readDocxCoreTitle(archive);
  return {
    title: coreTitle || score.titleText || score.headingText || fileNameWithoutExtension(fileName),
    html,
    categoryName: "",
    tags: [],
    favorite: false,
    sourceName: fileName,
    format: "docx",
  };
}

async function readDocxCoreTitle(archive: ZipArchive): Promise<string> {
  try {
    const bytes = await archive.read("docProps/core.xml");
    if (!bytes) return "";
    const document = parseXml(bytes, "docProps/core.xml");
    return byLocalName(document, "title")[0]?.textContent?.trim() || "";
  } catch {
    return "";
  }
}

function parseWordStyles(bytes: Uint8Array | null): Map<string, WordStyleInfo> {
  const styles = new Map<string, WordStyleInfo>();
  if (!bytes) return styles;
  const document = parseXml(bytes, "word/styles.xml");
  for (const style of byLocalName(document, "style")) {
    if (attrNS(style, WORD_NS, "type") && attrNS(style, WORD_NS, "type") !== "paragraph") continue;
    const id = attrNS(style, WORD_NS, "styleId");
    if (!id) continue;
    const name = attrNS(directChild(style, "name"), WORD_NS, "val");
    const basedOn = attrNS(directChild(style, "basedOn"), WORD_NS, "val");
    const outline = attrNS(directChild(directChild(style, "pPr"), "outlineLvl"), WORD_NS, "val");
    styles.set(id, { name, basedOn, outlineLevel: outline === "" ? null : Number(outline) });
  }
  return styles;
}

function parseWordNumbering(bytes: Uint8Array | null): Map<string, boolean> {
  const result = new Map<string, boolean>();
  if (!bytes) return result;
  const document = parseXml(bytes, "word/numbering.xml");
  const abstractFormats = new Map<string, boolean>();
  for (const abstractNum of byLocalName(document, "abstractNum")) {
    const id = attrNS(abstractNum, WORD_NS, "abstractNumId");
    if (!id) continue;
    const level = directChild(abstractNum, "lvl");
    const format = attrNS(directChild(level, "numFmt"), WORD_NS, "val").toLowerCase();
    abstractFormats.set(id, !["bullet", "none"].includes(format));
  }
  for (const num of byLocalName(document, "num")) {
    const id = attrNS(num, WORD_NS, "numId");
    const abstractId = attrNS(directChild(num, "abstractNumId"), WORD_NS, "val");
    if (id) result.set(id, abstractFormats.get(abstractId) ?? true);
  }
  return result;
}

function resolveWordHeading(styleId: string, context: DocxContext, visited = new Set<string>()): { level: number; title: boolean } | null {
  if (!styleId || visited.has(styleId)) return null;
  visited.add(styleId);
  const style = context.styles.get(styleId);
  const label = `${styleId} ${style?.name || ""}`.trim();
  if (/^(?:title|标题)$/i.test((style?.name || styleId).trim())) return { level: 1, title: true };
  const match = label.match(/(?:heading|标题)\s*([1-6])/i);
  if (match) return { level: Number(match[1]), title: false };
  if (style?.outlineLevel !== null && style?.outlineLevel !== undefined && style.outlineLevel >= 0 && style.outlineLevel <= 5) {
    return { level: style.outlineLevel + 1, title: false };
  }
  return style?.basedOn ? resolveWordHeading(style.basedOn, context, visited) : null;
}

function renderWordBlocks(container: Element, context: DocxContext, relationships: Map<string, OfficeRelationship>, score: { titleText: string; headingText: string }): string {
  const blocks: string[] = [];
  let list: { ordered: boolean; items: string[] } | null = null;
  const flushList = () => {
    if (!list) return;
    const tag = list.ordered ? "ol" : "ul";
    blocks.push(`<${tag}>${list.items.join("")}</${tag}>`);
    list = null;
  };

  for (const child of [...container.children]) {
    if (child.localName === "p") {
      const paragraph = renderWordParagraph(child, context, relationships);
      if (paragraph.list) {
        if (!list || list.ordered !== paragraph.list.ordered) { flushList(); list = { ordered: paragraph.list.ordered, items: [] }; }
        list.items.push(`<li>${paragraph.html}</li>`);
      } else {
        flushList();
        if (paragraph.heading) {
          const text = plainTextFromHtml(paragraph.html);
          if (paragraph.heading.title && !score.titleText) score.titleText = text;
          if (paragraph.heading.level === 1 && !score.headingText) score.headingText = text;
          blocks.push(`<h${paragraph.heading.level}>${paragraph.html}</h${paragraph.heading.level}>`);
        } else if (paragraph.html) {
          blocks.push(`<p>${paragraph.html}</p>`);
        }
      }
    } else if (child.localName === "tbl") {
      flushList();
      blocks.push(renderWordTable(child, context, relationships, score));
    } else if (child.localName === "sdt") {
      flushList();
      const content = directChild(child, "sdtContent");
      if (content) blocks.push(renderWordBlocks(content, context, relationships, score));
    } else if (["customXml", "ins", "moveTo"].includes(child.localName)) {
      flushList();
      blocks.push(renderWordBlocks(child, context, relationships, score));
    }
  }
  flushList();
  return blocks.join("");
}

function renderWordParagraph(paragraph: Element, context: DocxContext, relationships: Map<string, OfficeRelationship>): {
  html: string;
  heading: { level: number; title: boolean } | null;
  list: { ordered: boolean } | null;
} {
  const properties = directChild(paragraph, "pPr");
  const styleId = attrNS(directChild(properties, "pStyle"), WORD_NS, "val");
  let heading = resolveWordHeading(styleId, context);
  const outline = attrNS(directChild(properties, "outlineLvl"), WORD_NS, "val");
  if (outline !== "" && Number(outline) >= 0 && Number(outline) <= 5) heading = { level: Number(outline) + 1, title: false };
  const numPr = directChild(properties, "numPr");
  const numId = attrNS(directChild(numPr, "numId"), WORD_NS, "val");
  let list: { ordered: boolean } | null = null;
  if (numPr && numId && numId !== "0") list = { ordered: context.numbering.get(numId) ?? true };
  return { html: renderWordInline(paragraph, context, relationships), heading: list ? null : heading, list };
}

function renderWordInline(parent: Element, context: DocxContext, relationships: Map<string, OfficeRelationship>): string {
  let output = "";
  for (const child of [...parent.children]) {
    if (child.localName === "r") output += renderWordRun(child, context, relationships);
    else if (child.localName === "hyperlink") {
      const inner = renderWordInline(child, context, relationships);
      const rel = relationships.get(attrNS(child, OFFICE_REL_NS, "id"));
      if (inner && rel?.target && SAFE_LINK.test(rel.target)) output += `<a href="${escapeAttr(rel.target)}">${inner}</a>`;
      else output += inner;
    } else if (["ins", "moveTo", "fldSimple", "customXml"].includes(child.localName)) output += renderWordInline(child, context, relationships);
    else if (child.localName === "sdt") {
      const content = directChild(child, "sdtContent");
      if (content) output += renderWordInline(content, context, relationships);
    } else if (child.localName === "del" || child.localName === "moveFrom") continue;
  }
  return output;
}

function renderWordRun(run: Element, context: DocxContext, relationships: Map<string, OfficeRelationship>): string {
  const properties = directChild(run, "rPr");
  const bold = onOffProperty(directChild(properties, "b"));
  const italic = onOffProperty(directChild(properties, "i"));
  const underline = properties ? underlineProperty(directChild(properties, "u")) : false;
  const strike = onOffProperty(directChild(properties, "strike"));
  const vertical = attrNS(directChild(properties, "vertAlign"), WORD_NS, "val").toLowerCase();
  let content = "";
  const visit = (node: Element) => {
    for (const child of [...node.children]) {
      if (child.localName === "t" || child.localName === "instrText") {
        if (child.localName === "t") content += escapeHtml(child.textContent || "").replace(/\n/g, "<br>");
      } else if (child.localName === "tab") content += "\t";
      else if (child.localName === "br" || child.localName === "cr") content += "<br>";
      else if (child.localName === "noBreakHyphen") content += "-";
      else if (child.localName === "softHyphen") content += "&shy;";
      else if (child.localName === "drawing" || child.localName === "pict") content += renderWordDrawing(child, context);
      else if (child.localName === "AlternateContent") {
        const choice = directChild(child, "Choice") || directChild(child, "Fallback");
        if (choice) visit(choice);
      } else if (["rPr", "delText", "instrText", "fldChar", "commentReference"].includes(child.localName)) continue;
    }
  };
  visit(run);
  if (!content) return "";
  if (underline) content = `<u>${content}</u>`;
  if (strike) content = `<s>${content}</s>`;
  if (vertical === "superscript") content = `<sup>${content}</sup>`;
  else if (vertical === "subscript") content = `<sub>${content}</sub>`;
  if (italic) content = `<em>${content}</em>`;
  if (bold) content = `<strong>${content}</strong>`;
  return content;
}

function renderWordDrawing(drawing: Element, context: DocxContext): string {
  let relId = "";
  for (const blip of byLocalName(drawing, "blip")) {
    relId = attrNS(blip, OFFICE_REL_NS, "embed") || attrNS(blip, OFFICE_REL_NS, "link") || attrByLocalName(blip, "embed");
    if (relId) break;
  }
  if (!relId) {
    for (const imageData of byLocalName(drawing, "imagedata")) {
      relId = attrNS(imageData, OFFICE_REL_NS, "id") || attrByLocalName(imageData, "id");
      if (relId) break;
    }
  }
  const source = context.imageByRel.get(relId);
  if (!source) return "";
  const docPr = byLocalName(drawing, "docPr")[0];
  const alt = attrByLocalName(docPr, "descr") || attrByLocalName(docPr, "name") || "图片";
  return `<img src="${escapeAttr(source)}" alt="${escapeAttr(alt)}">`;
}

function renderWordTable(table: Element, context: DocxContext, relationships: Map<string, OfficeRelationship>, score: { titleText: string; headingText: string }): string {
  const rows: string[] = [];
  for (const row of directChildren(table, "tr")) {
    const cells: string[] = [];
    for (const cell of directChildren(row, "tc")) {
      const content = renderWordBlocks(cell, context, relationships, score);
      cells.push(`<td>${content || "<p><br></p>"}</td>`);
    }
    if (cells.length) rows.push(`<tr>${cells.join("")}</tr>`);
  }
  return rows.length ? `<table><tbody>${rows.join("")}</tbody></table>` : "";
}

function onOffProperty(element: Element | null): boolean {
  if (!element) return false;
  const value = attrNS(element, WORD_NS, "val").toLowerCase();
  return !["0", "false", "off", "none"].includes(value);
}

function underlineProperty(element: Element | null): boolean {
  if (!element) return false;
  return attrNS(element, WORD_NS, "val").toLowerCase() !== "none";
}

// ---------------------------------------------------------------------------
// ODT
// ---------------------------------------------------------------------------

interface OdtContext {
  textStyles: Map<string, { bold: boolean; italic: boolean; underline: boolean }>;
  listStyles: Map<string, boolean>;
  images: Map<string, string>;
}

async function parseOdt(bytes: Uint8Array, fileName: string): Promise<ImportedNoteDocument> {
  const archive = openZipArchive(bytes);
  const contentBytes = await archive.read("content.xml");
  if (!contentBytes) throw new Error("ODT 文件缺少正文");
  const document = parseXml(contentBytes, "content.xml");
  const bodyText = byLocalName(document, "text")[0];
  if (!bodyText) throw new Error("ODT 文件没有可导入的正文");
  const context: OdtContext = { textStyles: new Map(), listStyles: new Map(), images: new Map() };
  for (const style of [...byLocalName(document, "style"), ...byLocalName(document, "list-style")]) {
    const name = attrNS(style, ODT_STYLE_NS, "name");
    if (!name) continue;
    if (style.localName === "style") {
      const properties = directChild(style, "text-properties");
      if (properties) {
        context.textStyles.set(name, {
          bold: /^(?:bold|[6-9]00)$/i.test(attrNS(properties, ODT_FO_NS, "font-weight")),
          italic: attrNS(properties, ODT_FO_NS, "font-style").toLowerCase() === "italic",
          underline: /^solid$/i.test(attrNS(properties, ODT_FO_NS, "text-underline-style")),
        });
      }
    } else if (style.localName === "list-style") {
      context.listStyles.set(name, byLocalName(style, "list-level-style-number").length > 0);
    }
  }
  for (const image of byLocalName(document, "image")) {
    const href = attrNS(image, ODT_XLINK_NS, "href") || attrByLocalName(image, "href");
    if (!href || context.images.has(href)) continue;
    if (/^https?:\/\//i.test(href)) { context.images.set(href, href); continue; }
    const path = resolveArchivePath("", href);
    const mimeType = imageMimeType(path);
    if (!mimeType) continue;
    const imageBytes = await archive.read(path, MAX_IMPORT_IMAGE_BYTES);
    if (imageBytes?.length) context.images.set(href, `data:${mimeType};base64,${bytesToBase64(imageBytes)}`);
  }
  const score = { titleText: "" };
  const html = sanitizeNoteHtml(renderOdtBlocks(bodyText, context, score));
  if (!html || html === "<p><br></p>") throw new Error("ODT 文件没有可导入的正文");
  let metaTitle = "";
  try {
    const meta = parseXml(await archive.read("meta.xml"), "meta.xml");
    metaTitle = byLocalName(meta, "title")[0]?.textContent?.trim() || "";
  } catch { /* Optional metadata. */ }
  return {
    title: metaTitle || score.titleText || fileNameWithoutExtension(fileName),
    html,
    categoryName: "",
    tags: [],
    favorite: false,
    sourceName: fileName,
    format: "odt",
  };
}

function renderOdtBlocks(container: Element, context: OdtContext, score: { titleText: string }): string {
  const blocks: string[] = [];
  for (const child of [...container.children]) {
    switch (child.localName) {
      case "h": {
        const level = Math.min(6, Math.max(1, Number(attrNS(child, ODT_TEXT_NS, "outline-level")) || 1));
        const html = renderOdtInline(child, context);
        if (html) {
          if (!score.titleText) score.titleText = plainTextFromHtml(html);
          blocks.push(`<h${level}>${html}</h${level}>`);
        }
        break;
      }
      case "p": {
        const html = renderOdtInline(child, context);
        if (html) blocks.push(`<p>${html}</p>`);
        break;
      }
      case "list": {
        const styleName = attrNS(child, ODT_TEXT_NS, "style-name");
        const ordered = context.listStyles.get(styleName) ?? false;
        const items: string[] = [];
        for (const item of directChildren(child, "list-item")) {
          const parts: string[] = [];
          for (const part of [...item.children]) {
            if (part.localName === "p" || part.localName === "h") parts.push(renderOdtInline(part, context));
            else if (part.localName === "list") parts.push(renderOdtBlocks(part, context, score));
          }
          items.push(`<li>${parts.join("") || "<br>"}</li>`);
        }
        if (items.length) blocks.push(`<${ordered ? "ol" : "ul"}>${items.join("")}</${ordered ? "ol" : "ul"}>`);
        break;
      }
      case "table": {
        const rows: string[] = [];
        for (const row of directChildren(child, "table-row")) {
          const cells: string[] = [];
          for (const cell of directChildren(row, "table-cell")) {
            cells.push(`<td>${renderOdtBlocks(cell, context, score) || "<p><br></p>"}</td>`);
          }
          if (cells.length) rows.push(`<tr>${cells.join("")}</tr>`);
        }
        if (rows.length) blocks.push(`<table><tbody>${rows.join("")}</tbody></table>`);
        break;
      }
      case "section":
      case "list-item":
      case "table-cell":
        blocks.push(renderOdtBlocks(child, context, score));
        break;
      default:
        break;
    }
  }
  return blocks.join("");
}

function renderOdtInline(parent: Node, context: OdtContext): string {
  let output = "";
  for (const node of [...parent.childNodes]) {
    if (node.nodeType === Node.TEXT_NODE) {
      const text = (node.textContent || "").replace(/\s+/g, " ");
      if (text.trim()) output += escapeHtml(text);
      continue;
    }
    if (node.nodeType !== Node.ELEMENT_NODE) continue;
    const element = node as Element;
    if (element.localName === "s") {
      output += "&nbsp;".repeat(Math.max(1, Number(attrNS(element, ODT_TEXT_NS, "c")) || 1));
    } else if (element.localName === "tab") {
      output += "&emsp;";
    } else if (element.localName === "line-break") {
      output += "<br>";
    } else if (element.localName === "a") {
      const href = attrNS(element, ODT_XLINK_NS, "href") || attrByLocalName(element, "href");
      const inner = renderOdtInline(element, context);
      output += inner && SAFE_LINK.test(href) ? `<a href="${escapeAttr(href)}">${inner}</a>` : inner;
    } else if (element.localName === "span") {
      let inner = renderOdtInline(element, context);
      const style = context.textStyles.get(attrNS(element, ODT_TEXT_NS, "style-name"));
      if (style?.underline) inner = `<u>${inner}</u>`;
      if (style?.italic) inner = `<em>${inner}</em>`;
      if (style?.bold) inner = `<strong>${inner}</strong>`;
      output += inner;
    } else if (element.localName === "frame") {
      const image = directChild(element, "image") || byLocalName(element, "image")[0];
      if (image) {
        const href = attrNS(image, ODT_XLINK_NS, "href") || attrByLocalName(image, "href");
        const source = context.images.get(href);
        if (source) {
          const alt = attrNS(element, ODT_DRAW_NS, "name") || byLocalName(element, "title")[0]?.textContent?.trim() || "图片";
          output += `<img src="${escapeAttr(source)}" alt="${escapeAttr(alt)}">`;
        }
      }
    } else if (element.localName === "note") {
      continue;
    } else {
      output += renderOdtInline(element, context);
    }
  }
  return output;
}

function plainTextFromHtml(html: string): string {
  const template = document.createElement("template");
  template.innerHTML = html;
  return (template.content.textContent || "").replace(/\s+/g, " ").trim();
}
