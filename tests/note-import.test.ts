import { describe, expect, it } from "vitest";
import {
  getNoteImportFormat,
  isJsonBackupFile,
  parseNoteImportFile,
  sanitizeNoteHtml,
} from "../src/services/note-import";
import { makeDocxFixture, makeOdtFixture } from "./helpers/office-fixtures";

function makeFile(name: string, content: string | Uint8Array, type = "") {
  return new File([content instanceof Uint8Array ? new Uint8Array(content) : content], name, { type });
}

describe("note file import", () => {
  it("detects supported note formats and keeps JSON backups separate", () => {
    expect(getNoteImportFormat("guide.md")).toBe("markdown");
    expect(getNoteImportFormat("guide.markdown")).toBe("markdown");
    expect(getNoteImportFormat("notes.txt")).toBe("text");
    expect(getNoteImportFormat("page.htm")).toBe("html");
    expect(getNoteImportFormat("legacy.rtf")).toBe("rtf");
    expect(getNoteImportFormat("report.docx")).toBe("docx");
    expect(getNoteImportFormat("report.odt")).toBe("odt");
    expect(getNoteImportFormat("old.doc")).toBe("doc");
    expect(getNoteImportFormat("paper.pdf")).toBeNull();
    expect(isJsonBackupFile("easynote-backup.json")).toBe(true);
  });

  it("imports Markdown metadata, GFM tables, Mermaid and sanitizes untrusted HTML", async () => {
    const markdown = `---
title: "Markdown 导入"
category: 学习
tags: [复习, 重点]
favorite: true
---

# 页面标题

正文包含 **加粗**、*斜体* 和 [安全链接](https://example.com/docs)。

| 名称 | 值 |
| --- | --- |
| A | 1 |

\`\`\`mermaid
flowchart TD
A --> B
\`\`\`

<script>window.__importXss = true</script>
<img src="missing.png" alt="本地图片" onerror="window.__importXss = true">
[危险链接](javascript:alert(1))
`;
    const imported = await parseNoteImportFile(makeFile("guide.md", markdown, "text/markdown"));
    expect(imported.format).toBe("markdown");
    expect(imported.title).toBe("Markdown 导入");
    expect(imported.categoryName).toBe("学习");
    expect(imported.tags).toEqual(["复习", "重点"]);
    expect(imported.favorite).toBe(true);
    expect(imported.html).toContain("<h1>页面标题</h1>");
    expect(imported.html).toContain("<strong>加粗</strong>");
    expect(imported.html).toContain("<em>斜体</em>");
    expect(imported.html).toContain("<table>");
    expect(imported.html).toContain('href="https://example.com/docs"');
    expect(imported.html).toContain('class="mermaid-diagram"');
    expect(imported.html).toContain("data-mermaid-source=");
    expect(imported.html).toContain("[图片：本地图片]");
    expect(imported.html).not.toContain("<script");
    expect(imported.html).not.toContain("onerror");
    expect(imported.html).not.toContain('href="javascript:');
  });

  it("imports plain text with paragraph and line-break preservation", async () => {
    const imported = await parseNoteImportFile(makeFile("notes.txt", "<第一行>\n第二行\n\n第二段\t内容"));
    expect(imported.title).toBe("notes");
    expect(imported.format).toBe("text");
    expect(imported.html).toBe("<p>&lt;第一行&gt;<br>第二行</p><p>第二段\u2003内容</p>");
  });

  it("imports HTML while removing unsafe content and unsupported local images", async () => {
    const html = `<!doctype html><html><head><title>HTML 导入标题</title><script>alert(1)</script></head>
<body><h2>章节</h2><p onclick="alert(2)">正文 <a href="javascript:alert(3)">坏链接</a> <a href="https://example.com">好链接</a></p>
<img src="photo.png" alt="本地图"><img src="data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=" alt="内嵌图"></body></html>`;
    const imported = await parseNoteImportFile(makeFile("page.html", html, "text/html"));
    expect(imported.title).toBe("HTML 导入标题");
    expect(imported.html).toContain("<h2>章节</h2>");
    expect(imported.html).toContain('href="https://example.com"');
    expect(imported.html).toContain("[图片：本地图]");
    expect(imported.html).toContain('alt="内嵌图"');
    expect(imported.html).toContain('src="data:image/png;base64,');
    expect(imported.html).not.toContain("onclick");
    expect(imported.html).not.toContain("javascript:");
    expect(imported.html).not.toContain("<script");
  });

  it("imports RTF Unicode and paragraph breaks", async () => {
    const rtf = String.raw`{\rtf1\ansi\ansicpg936{\fonttbl{\f0 Arial;}}\u20320?\u22909?\par Second line}`;
    const imported = await parseNoteImportFile(makeFile("legacy.rtf", rtf, "application/rtf"));
    expect(imported.title).toBe("legacy");
    expect(imported.format).toBe("rtf");
    expect(imported.html).toContain("你好");
    expect(imported.html).toContain("Second line");
    expect(imported.html).toContain("<br>");
  });

  it("restores EasyNote attachment images when the resolver can resolve them", async () => {
    const imported = await parseNoteImportFile(
      makeFile("roundtrip.md", "![旧图](easynote-attachment:att-1){size=medium align=left wrap=side}"),
      { resolveAttachmentUrl: (id) => id === "att-1" ? "blob:restored-attachment" : null },
    );
    expect(imported.html).toContain('src="blob:restored-attachment"');
    expect(imported.html).toContain('data-attachment-id="att-1"');
    expect(imported.html).not.toContain("{size=");
  });

  it.each([0, 8] as const)("imports DOCX content with zip method %i", async (method) => {
    const imported = await parseNoteImportFile(makeFile("report.docx", makeDocxFixture(method), "application/vnd.openxmlformats-officedocument.wordprocessingml.document"));
    expect(imported.format).toBe("docx");
    expect(imported.title).toBe("年度总结 DOCX");
    expect(imported.html).toContain("<h1>文档正文标题</h1>");
    expect(imported.html).toContain("<strong><em>加粗斜体</em></strong>");
    expect(imported.html).toContain("正文与");
    expect(imported.html).toContain('href="https://example.com/docs"');
    expect(imported.html).toContain(">链接</a>");
    expect(imported.html).toContain("<ul><li>无序项目</li></ul>");
    expect(imported.html).toContain("<ol><li>有序项目</li></ol>");
    expect(imported.html).toContain("<table>");
    expect(imported.html).toContain("单元格 A");
    expect(imported.html).toContain('src="data:image/png;base64,');
    expect(imported.html).toContain('alt="导入图片"');
  });

  it.each([0, 8] as const)("imports ODT content with zip method %i", async (method) => {
    const imported = await parseNoteImportFile(makeFile("report.odt", makeOdtFixture(method), "application/vnd.oasis.opendocument.text"));
    expect(imported.format).toBe("odt");
    expect(imported.title).toBe("ODT 导入文档");
    expect(imported.html).toContain("<h1>ODT 正文标题</h1>");
    expect(imported.html).toContain("<strong><em>重点</em></strong>");
    expect(imported.html).toContain("<ul><li>无序项目</li></ul>");
    expect(imported.html).toContain("<ol><li>有序项目</li></ol>");
    expect(imported.html).toContain("<table>");
    expect(imported.html).toContain("ODT 单元格");
    expect(imported.html).toContain('src="data:image/png;base64,');
    expect(imported.html).toContain('alt="ODT 图片"');
  });

  it("rejects unsupported legacy binary Word files with a clear message", async () => {
    const file = makeFile("old.doc", new Uint8Array([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]));
    await expect(parseNoteImportFile(file)).rejects.toThrow("旧版二进制 .doc");
  });

  it("removes arbitrary classes and data attributes during sanitization", () => {
    const html = sanitizeNoteHtml('<div class="sidebar mermaid-diagram" data-evil="1" data-size="full" contenteditable="true">内容</div>');
    expect(html).toContain('class="mermaid-diagram"');
    expect(html).toContain('data-size="full"');
    expect(html).not.toContain("sidebar");
    expect(html).not.toContain("data-evil");
    expect(html).not.toContain('contenteditable="true"');
  });
});
