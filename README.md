# PasteNote

浏览器侧边栏笔记扩展，支持快速记录、网页收藏、分类标签、8 色标记、置顶归档、图片预览和腾讯云 COS 同步。

[Edge 商店](https://microsoftedge.microsoft.com/addons/detail/pastenote/nghodiikfbjefielfngnfflhjhhnliac) · [下载 v1.4.3](https://cnb.cool/IIIStudio/Code/Greasemonkey/PasteNote/-/releases) · [演示视频](https://www.bilibili.com/video/BV1qbAKzBEsv/)

## 安装

可通过 Edge 商店安装，或手动加载：

1. 下载并解压 ZIP 文件。
2. 打开 `edge://extensions/` 或 `chrome://extensions/`，开启「开发者模式」。
3. 点击「加载已解压的扩展程序」，选择包含 `manifest.json` 的目录。

安装后点击工具栏图标打开侧边栏，快捷键为 `Ctrl+Shift+Y`。

## 使用

| 操作 | 方法 |
| --- | --- |
| 新建笔记 | 点击「新建」，填写标题、内容、标签和图片链接 |
| 收藏网页 | 点击「添加」，保存当前页面标题和 URL |
| 复制或打开 | 单击普通笔记复制内容，单击带 URL 标签的笔记打开链接 |
| 右键插入 | 在输入框右键 →「PasteNote - 插入笔记」，默认显示全部分类 |
| 整理笔记 | 悬停卡片，可编辑、删除、置顶、更换颜色或归档 |
| 分类与标签 | 点击分类切换，右键分类可重命名或删除；点击标签可组合筛选 |
| 搜索与日期 | 搜索标题、内容和标签；输入 `YYYY-MM-DD` 或点击活跃度日历按日期筛选 |
| 查看归档 | 关闭「归档」开关显示已归档笔记，点击卡片归档按钮可还原 |

图片支持 JPEG、PNG、GIF、WebP，最大 5MB，上传至 p.sda1.dev；开启「图片」开关可悬停预览。

## 数据与同步

- **本地备份**：通过「导入 / 导出」读写 JSON，包含笔记、分类和归档状态，兼容旧版数据。
- **云同步**：填写腾讯云 COS 的 SecretId、SecretKey、Bucket 和 Region 后启用，保存修改时自动上传，也可通过「云端上传 / 云端下载」手动操作。
- **云端下载**：确认后覆盖本地数据。建议在 COS 开启版本控制。

## 界面预览

![界面预览1](./image/8.jpg)

![界面预览2](./image/9.jpg)

## 项目与许可

[CNB](https://cnb.cool/IIIStudio/Code/Greasemonkey/PasteNote/) · [GitHub](https://github.com/IIIStudio/PasteNote) · [许可证](LICENSE)

欢迎提交 Issue 和 Pull Request。
