import { describe, expect, it } from "vitest";
import { editorHtmlToMarkdown, markdownToEditorHtml, normalizeEditorDom } from "../src/services/markdown-codec";

const COMMON_MARKDOWN = `# 一级标题

#### 四级标题

##### 五级标题

###### 六级标题

正文包含 **粗体**、*斜体*、~~删除线~~ 和 \`行内代码\`。

> 外层引用
>
> > 嵌套引用

- [x] 已完成
- [ ] 未完成

| 左对齐 | 居中 | 右对齐 |
| :--- | :---: | ---: |
| A | B | C |

1. 第一项
   - 子项一
   - 子项二
2. 第二项

\`\`\`js
const value = 1 < 2;
\`\`\`

[参考链接](https://example.com/docs)

---

![示意图](https://example.com/image.png){size=small align=left width=240px}

<!-- easynote:image-clear -->

清理浮动后的段落。

\`\`\`mermaid
flowchart TD
A --> B
\`\`\`
`;

describe("markdown codec", () => {
  it("converts common Markdown and GFM structures into editable rich HTML", () => {
    const html = markdownToEditorHtml(COMMON_MARKDOWN);
    expect(html).toContain("<h1>一级标题</h1>");
    expect(html).toContain("<h4>四级标题</h4>");
    expect(html).toContain("<h5>五级标题</h5>");
    expect(html).toContain("<h6>六级标题</h6>");
    expect(html).toContain("<strong>粗体</strong>");
    expect(html).toContain("<em>斜体</em>");
    expect(html).toContain("<del>删除线</del>");
    expect(html).toContain("<code>行内代码</code>");
    expect(html).toContain("<blockquote>");
    expect(html).toContain("嵌套引用");
    expect(html).toContain('class="table-scroll"');
    expect(html).toContain("<table>");
    expect(html).toContain('<th align="left">左对齐</th>');
    expect(html).toContain('<th align="center">居中</th>');
    expect(html).toContain('<th align="right">右对齐</th>');
    expect(html).toContain('class="task-list"');
    expect(html).toContain('class="task-list-item"');
    expect(html).toContain('type="checkbox"');
    expect(html).toContain("checked");
    expect(html).not.toContain('disabled=""');
    expect(html).toContain("<ol>");
    expect(html).toContain("<ul>");
    expect(html).toContain('data-code-language="js"');
    expect(html).toContain("const value = 1 &lt; 2;");
    expect(html).toContain('href="https://example.com/docs"');
    expect(html).toContain("<hr>");
    expect(html).toContain('data-size="small"');
    expect(html).toContain('data-align="left"');
    expect(html).toContain("width: 240px");
    expect(html).toContain('data-image-clear="true"');
    expect(html).toContain('class="mermaid-diagram"');
    expect(html).toContain("data-mermaid-source=");
  });

  it("round-trips tables, task lists, nested lists, headings and fenced code back to Markdown", () => {
    const html = markdownToEditorHtml(COMMON_MARKDOWN);
    const markdown = editorHtmlToMarkdown(html);
    expect(markdown).toContain("# 一级标题");
    expect(markdown).toContain("#### 四级标题");
    expect(markdown).toContain("##### 五级标题");
    expect(markdown).toContain("###### 六级标题");
    expect(markdown).toContain("**粗体**");
    expect(markdown).toContain("*斜体*");
    expect(markdown).toContain("~~删除线~~");
    expect(markdown).toContain("`行内代码`");
    expect(markdown).toContain("> 外层引用");
    expect(markdown).toContain("> > 嵌套引用");
    expect(markdown).toContain("- [x] 已完成");
    expect(markdown).toContain("- [ ] 未完成");
    expect(markdown).toContain("| 左对齐 | 居中 | 右对齐 |");
    expect(markdown).toContain("| :--- | :---: | ---: |");
    expect(markdown).toContain("| A | B | C |");
    expect(markdown).toContain("1. 第一项");
    expect(markdown).toContain("   - 子项一");
    expect(markdown).toContain("2. 第二项");
    expect(markdown).toContain("```js\nconst value = 1 < 2;\n```");
    expect(markdown).toContain("[参考链接](https://example.com/docs)");
    expect(markdown).toContain("\n---\n");
    expect(markdown).toContain("![示意图](https://example.com/image.png){size=small align=left wrap=below width=240px}");
    expect(markdown).toContain("<!-- easynote:image-clear -->");
    expect(markdown).toContain("```mermaid\nflowchart TD");

    const rebuilt = markdownToEditorHtml(markdown);
    expect(rebuilt).toContain('class="table-scroll"');
    expect(rebuilt).toContain("<table>");
    expect(rebuilt).toContain("<h4>四级标题</h4>");
    expect(rebuilt).toContain("<del>删除线</del>");
    expect(rebuilt).toContain('class="task-list"');
    expect(rebuilt).toContain('type="checkbox"');
    expect(rebuilt).toContain('data-code-language="js"');
    expect(rebuilt).toContain('data-image-clear="true"');
  });

  it("escapes raw HTML when used by the in-app Markdown editor", () => {
    const html = markdownToEditorHtml('<script>window.bad = true</script>\n\n正常正文', { allowHtml: false });
    expect(html).toContain("&lt;script&gt;window.bad = true&lt;/script&gt;");
    expect(html).not.toContain("<script>");
  });

  it("serializes attachment images and restores them through the resolver", () => {
    const html = '<p><img src="blob:attachment-url" data-attachment-id="att-9" alt="示例图" data-size="medium" data-align="right" data-wrap="side"></p>';
    const markdown = editorHtmlToMarkdown(html);
    expect(markdown).toBe("![示例图](easynote-attachment:att-9){size=medium align=right wrap=side}");
    const restored = markdownToEditorHtml(markdown, { resolveAttachmentUrl: (id) => id === "att-9" ? "blob:restored" : null });
    expect(restored).toContain('src="blob:restored"');
    expect(restored).toContain('data-attachment-id="att-9"');
    expect(restored).toContain('data-size="medium"');
    expect(restored).toContain('data-align="right"');
    expect(restored).toContain('data-wrap="side"');
  });

  it("wraps tables and enables task checkboxes when normalizing existing note HTML", () => {
    const root = document.createElement("div");
    root.innerHTML = '<table><tr><th>A</th></tr><tr><td>1</td></tr></table><ul><li><input type="checkbox" disabled>任务</li></ul>';
    normalizeEditorDom(root);
    expect(root.querySelector(".table-scroll > table")).not.toBeNull();
    const checkbox = root.querySelector<HTMLInputElement>("input[type='checkbox']");
    expect(checkbox?.disabled).toBe(false);
    expect(checkbox?.getAttribute("contenteditable")).toBe("false");
    expect(root.querySelector("ul.task-list > li.task-list-item")).not.toBeNull();
  });
});
