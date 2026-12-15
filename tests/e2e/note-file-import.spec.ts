import { expect, test, type Page } from "@playwright/test";
import { makeDocxFixture, makeOdtFixture } from "../helpers/office-fixtures";

async function preparePage(page: Page) {
  await page.goto("/#/notes");
  await expect(page.locator("#workspace")).toBeVisible();
  await expect(page.locator("#saveIndicator")).not.toHaveClass(/failed/);
  await page.waitForTimeout(450);
  await page.locator("#safetyBackdrop").waitFor({ state: "visible", timeout: 1_500 }).catch(() => undefined);
  if (await page.locator("#safetyBackdrop").isVisible()) await page.locator("#safetyClose").click();
}

test("batch imports Markdown, text, HTML, DOCX and ODT as separate editable notes", async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== "desktop-chromium", "desktop batch file import regression runs once");
  await preparePage(page);
  await expect(page.locator("#allCount")).toHaveText("3");

  await page.locator("#importButton").click();
  await expect(page.locator("#noteImportBackdrop")).toBeVisible();
  await expect(page.locator("#noteImportTitle")).toHaveText("批量导入笔记");
  await page.locator("#noteImportFolder").selectOption({ label: "学习" });

  const markdown = `---
title: "项目导入计划"
tags: [项目, 导入]
---

## 导入后的正文

#### 四级标题

这里包含 **关键内容**、~~已废弃~~、\`行内代码\` 和 [参考链接](https://example.com/guide)。

> 引用正文
>
> > 嵌套引用

- [x] 已完成任务
- [ ] 未完成任务

| 名称 | 数值 | 说明 |
| :--- | ---: | :---: |
| 表格一 | 10 | 正确保留 |
| 表格二 | 20 | 第二行 |

1. 有序项目一
   - 嵌套子项
2. 有序项目二

\`\`\`js
const table = "kept";
\`\`\`

---

<script>window.__noteImportXss = true</script>
<img src="missing.png" alt="无效图片" onerror="window.__noteImportXss = true">
`;
  const html = `<!doctype html><html><head><title>网页摘录</title></head>
<body><h2>网页章节</h2><p onclick="window.__noteImportXss = true">HTML 正文</p><script>window.__noteImportXss = true</script></body></html>`;

  await page.locator("#noteImportFile").setInputFiles([
    { name: "01-计划.md", mimeType: "text/markdown", buffer: Buffer.from(markdown) },
    { name: "02-随记.txt", mimeType: "text/plain", buffer: Buffer.from("纯文本第一行\n第二行\n\n第二段") },
    { name: "03-网页.html", mimeType: "text/html", buffer: Buffer.from(html) },
    { name: "04-文档.docx", mimeType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document", buffer: makeDocxFixture() },
    { name: "05-文档.odt", mimeType: "application/vnd.oasis.opendocument.text", buffer: makeOdtFixture() },
    { name: "06-忽略.pdf", mimeType: "application/pdf", buffer: Buffer.from("%PDF-1.7 not supported") },
  ]);

  await expect(page.locator("#noteImportQueue")).toBeVisible();
  await expect(page.locator("#noteImportQueue")).toContainText("已选择 6 个文件");
  await expect(page.locator("#noteImportQueue li.unsupported")).toHaveCount(1);
  await expect(page.locator("#noteImportConfirm")).toHaveText("导入 5 篇");
  await page.locator("#noteImportConfirm").click();

  await expect(page.locator("#noteImportBackdrop")).toBeHidden();
  await expect(page.locator("#toast")).toHaveText("已导入 5 篇笔记，跳过 1 个文件");
  await expect(page.locator("#allCount")).toHaveText("8");
  await expect(page.locator("#titleInput")).toHaveValue("项目导入计划");
  await expect(page.locator("#categorySelect option:checked")).toContainText("学习");
  await expect(page.locator("#contentEditor")).toContainText("导入后的正文");
  await expect(page.locator("#contentEditor strong")).toHaveText("关键内容");
  await expect(page.locator("#contentEditor h4")).toHaveText("四级标题");
  await expect(page.locator("#contentEditor del")).toHaveText("已废弃");
  await expect(page.locator("#contentEditor blockquote").first()).toContainText("引用正文");
  await expect(page.locator("#contentEditor pre[data-code-language='js']")).toContainText('const table = "kept";');
  await expect(page.locator("#contentEditor hr")).toHaveCount(1);
  const markdownTable = page.locator("#contentEditor .table-scroll table");
  await expect(markdownTable).toBeVisible();
  await expect(markdownTable.locator("th")).toHaveText(["名称", "数值", "说明"]);
  await expect(markdownTable.locator("tbody tr")).toHaveCount(2);
  await expect(markdownTable).toContainText("表格一");
  const markdownTableStyle = await markdownTable.evaluate((table) => ({
    collapse: getComputedStyle(table).borderCollapse,
    cellBorder: getComputedStyle(table.querySelector("td") as HTMLTableCellElement).borderRightStyle,
    cellPadding: getComputedStyle(table.querySelector("td") as HTMLTableCellElement).paddingLeft,
  }));
  expect(markdownTableStyle.collapse).toBe("collapse");
  expect(markdownTableStyle.cellBorder).toBe("solid");
  expect(markdownTableStyle.cellPadding).not.toBe("0px");
  const taskCheckboxes = page.locator("#contentEditor ul.task-list input[type='checkbox']");
  await expect(taskCheckboxes).toHaveCount(2);
  await expect(taskCheckboxes.nth(0)).toBeChecked();
  await expect(taskCheckboxes.nth(1)).not.toBeChecked();
  await expect(taskCheckboxes.nth(0)).toBeEnabled();
  await taskCheckboxes.nth(1).click();
  await expect(taskCheckboxes.nth(1)).toBeChecked();
  await expect(page.locator("#contentEditor script")).toHaveCount(0);
  await expect(page.locator("#contentEditor img")).toHaveCount(0);
  await expect(page.locator("#saveIndicator")).toContainText("已验证保存");

  await page.locator("#modeToggle").click();
  const markdownEditor = page.locator("#markdownEditor");
  await expect(markdownEditor).toBeVisible();
  const markdownSource = await markdownEditor.inputValue();
  expect(markdownSource).toContain("#### 四级标题");
  expect(markdownSource).toContain("~~已废弃~~");
  expect(markdownSource).toContain("| 名称 | 数值 | 说明 |");
  expect(markdownSource).toContain("| :--- | ---: | :---: |");
  expect(markdownSource).toContain("| 表格一 | 10 | 正确保留 |");
  expect(markdownSource).toContain("- [x] 已完成任务");
  expect(markdownSource).toContain("- [x] 未完成任务");
  expect(markdownSource).toContain("> 引用正文");
  expect(markdownSource).toContain("1. 有序项目一");
  expect(markdownSource).toContain("   - 嵌套子项");
  expect(markdownSource).toContain('```js\nconst table = "kept";\n```');
  expect(markdownSource).toContain("[参考链接](https://example.com/guide)");

  await page.locator("#modeToggle").click();
  await expect(page.locator("#contentEditor")).toBeVisible();
  await expect(page.locator("#contentEditor .table-scroll table")).toBeVisible();
  await expect(page.locator("#contentEditor .table-scroll table")).toContainText("正确保留");
  await expect(page.locator("#contentEditor h4")).toHaveText("四级标题");
  await expect(page.locator("#contentEditor del")).toHaveText("已废弃");
  await expect(page.locator("#contentEditor ul.task-list input[type='checkbox']")).toHaveCount(2);
  await expect(page.locator("#contentEditor ul.task-list input[type='checkbox']").nth(1)).toBeChecked();
  await expect(page.locator("#saveIndicator")).toContainText("已验证保存");

  const stored = await page.evaluate(async () => {
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open("easynote-db");
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    const notes = await new Promise<any[]>((resolve, reject) => {
      const request = db.transaction("notes", "readonly").objectStore("notes").getAll();
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    const attachments = await new Promise<any[]>((resolve, reject) => {
      const request = db.transaction("attachments", "readonly").objectStore("attachments").getAll();
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    db.close();
    return { notes, attachmentCount: attachments.length };
  });
  expect(stored.notes).toHaveLength(8);
  expect(stored.attachmentCount).toBe(1);
  const imported = stored.notes.filter((note) => note.title !== "欢迎使用 EasyNote" && note.title !== "本周学习计划" && note.title !== "产品灵感收集");
  expect(imported.map((note) => note.title).sort()).toEqual(["ODT 导入文档", "年度总结 DOCX", "项目导入计划", "网页摘录", "02-随记"].sort());
  expect(new Set(imported.map((note) => note.categoryId))).toEqual(new Set(["study"]));

  await page.locator("#noteList .note-card").filter({ hasText: "年度总结 DOCX" }).click();
  await expect(page.locator("#titleInput")).toHaveValue("年度总结 DOCX");
  await expect(page.locator("#contentEditor")).toContainText("文档正文标题");
  await expect(page.locator("#contentEditor .table-scroll table")).toBeVisible();
  await expect(page.locator("#contentEditor .table-scroll table")).toContainText("单元格 A");
  const importedImage = page.locator("#contentEditor img");
  await expect(importedImage).toBeVisible();
  await expect.poll(() => importedImage.evaluate((image: HTMLImageElement) => image.naturalWidth > 0 && image.naturalHeight > 0)).toBe(true);

  await page.reload();
  await page.waitForTimeout(450);
  await page.locator("#safetyBackdrop").waitFor({ state: "visible", timeout: 1_500 }).catch(() => undefined);
  if (await page.locator("#safetyBackdrop").isVisible()) await page.locator("#safetyClose").click();
  await expect(page.locator("#noteList .note-card").filter({ hasText: "年度总结 DOCX" })).toBeVisible();
  await page.locator("#noteList .note-card").filter({ hasText: "年度总结 DOCX" }).click();
  await expect(page.locator("#titleInput")).toHaveValue("年度总结 DOCX");
  const reloadedImage = page.locator("#contentEditor img[data-attachment-id]");
  await expect(reloadedImage).toBeVisible();
  await expect.poll(() => reloadedImage.evaluate((image: HTMLImageElement) => image.naturalWidth > 0 && image.naturalHeight > 0)).toBe(true);
  await expect.poll(() => page.evaluate(() => (window as any).__noteImportXss)).toBeUndefined();
});
