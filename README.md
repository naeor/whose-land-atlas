# Whose Land? — Digital Atlas

UCSB HIST 17A（North America Before 1800）Graphic History Project 的电子版。
正式地址：<https://hist17a.libevra.com/>（纸质版二维码指向此地址，不得更改）。

## 目录

| 路径 | 内容 |
|---|---|
| `data/` | 原始数据包（与 `manifest.json` 的 SHA-256 一致）和纸质版 PDF。**只读，不修改。** |
| `scripts/build.mjs` | 无依赖构建脚本：校验数据包 → 按 `projection.json` 投影 → 与纸质 SVG 逐点比对 → 生成 `docs/atlas.json`，并给 CSS/JS 加版本戳 |
| `docs/` | 网站本体（GitHub Pages 从这里发布）：`index.html`、`styles.css`、`app.js`、`atlas.json`、`print/`（纸质版 PDF）、`data/`（GeoJSON 下载）、`CNAME` |
| `screenshots/` | 验收截图 |

## 构建与本地预览

```powershell
node scripts/build.mjs
python -m http.server 5190 --directory docs
```

构建会在以下情况失败：数据包哈希不符、GeoJSON 属性与 `layers.json` 文字不一致、出现纸质结构（`paper_structure`）、投影结果与纸质 SVG 偏差超过 0.02 pt。

## 设计约定

- 历史几何只投影、不修改；所有图层共用一个矩阵变换，不单独缩放。
- 视觉语言沿用 Libevra：绿灰中性色、20px 卡片圆角、系统字体层级、220–260ms 状态过渡。默认材质为 B2「分层玻璃」：固定光斑壁纸 + 磨砂玻璃卡片（白色内高光、细描边、柔和墨色阴影，模糊 9.1px）。为保证可读，光斑强度 55%（Libevra 为 85%）、玻璃填充加厚、灰字加深一级，所有文字对实际背景像素 ≥ 4.5:1；地图纸面本身不透明。系统开启「减少透明度」或「高对比度」时自动变为实底。
- 无框架、无第三方依赖、无统计脚本；页面带 CSP。

## 部署

GitHub Pages（分支 `main`，目录 `/docs`），自定义域名 `hist17a.libevra.com`。DNS 在 Namecheap：`hist17a` CNAME → `naeor.github.io`。与 Libevra 主站服务器完全分离。
