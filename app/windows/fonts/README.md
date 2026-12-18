# Windows 工作台离线字体

这些字体仅用于 Windows 工作台。首启页保留独立的 Geist 和 JetBrains Mono。打包时保留本目录的两个 OFL 文本。

## Inter Tight 3.004

直接从 [设计稿源样式](../../../docs/design/shell/design.src/styles.css) 内的三条 Inter Tight `@font-face` 声明提取 Base64，未更改字体二进制。该样式文件的 Git 对象为 `b46d5e8b3dc395f9a16072f1f515cbc49e3a4b69`。三个文件分别包含 231 个 Unicode 码位，依次对应 400、500、600 字重。

版权归 The Inter Project Authors。保留 [SIL OFL 1.1 原文](./inter-tight-OFL.txt)，取自 [Google Fonts 固定版本](https://github.com/google/fonts/blob/f8656d9819bfc7754f09a597410c58825a5efcfc/ofl/intertight/OFL.txt)。

## Scenix UI SC

基于 Adobe [Source Han Sans SC VF 2.005](https://github.com/adobe-fonts/source-han-sans/blob/a4f7cf94edfb9d7ffbdfc4841de276358bd7e0f2/Variable/TTF/SourceHanSansSC-VF.ttf) 生成。原始 TTF 的 SHA-256 为 `68f866374d8ff04d2103c5b2907f1cab2dbec91ac0fb6ad0b801c6db0c1faa80`。版权归 Adobe。衍生字库继续使用 [SIL OFL 1.1](./source-han-sans-OFL.txt)，保留了 [上游许可与商标声明](https://github.com/adobe-fonts/source-han-sans/blob/a4f7cf94edfb9d7ffbdfc4841de276358bd7e0f2/LICENSE.txt)，字体家族及 PostScript 名称已改用 Scenix UI SC。

使用 Python 3.13、uharfbuzz 0.57.0（HarfBuzz 15.0.0）、FontTools 4.62.1 与 Brotli 1.2.1。字库共覆盖 7,639 个 Unicode 码位，保留 GB 2312 全部 7,445 个双字节字符、可打印 ASCII 和常用标点，限定 `wght` 轴为 400–600，默认 400。缺字由系统字体补充。使用以下脚本从上游 TTF 重新生成。

```python
from fontTools.ttLib import TTFont
from io import BytesIO
from pathlib import Path
import uharfbuzz as hb

src = hb.Face(Path("SourceHanSansSC-VF.ttf").read_bytes())
gb = {ord(c) for a in range(161, 248) for b in range(161, 255)
      for c in bytes((a, b)).decode("gb2312", errors="ignore")}
chars = gb | {0xB7, 0xA5} | set(range(0x20, 0x7F))
for first, end in [(0x2000, 0x2070), (0x2190, 0x2200), (0x3000, 0x3040), (0xFF01, 0xFF66)]:
    chars.update(range(first, end))
cfg = hb.SubsetInput()
cfg.unicode_set.update(chars)
cfg.name_id_set.add_range(0, 271)
cfg.flags |= hb.SubsetFlags.OPTIMIZE_IUP_DELTAS
if not cfg.set_axis_range(src, "wght", 400, 600, 400):
    raise ValueError("Invalid weight axis")
font = TTFont(BytesIO(cfg.subset(src).blob.data), recalcTimestamp=False)
font["OS/2"].usWeightClass = 400
name = font["name"]
for entry in list(name.names):
    if entry.nameID in (1, 2, 3, 4, 6, 16, 17, 25) or 265 <= entry.nameID <= 271:
        name.names.remove(entry)
for key, label in {1: "Scenix UI SC", 2: "Regular", 3: "2.005;ScenixUISc-Regular",
                   4: "Scenix UI SC", 6: "ScenixUISc-Regular", 25: "ScenixUISc"}.items():
    name.setName(label, key, 3, 1, 0x409)
for inst in font["fvar"].instances:
    inst.postscriptNameID = 0xFFFF
font.flavor = "woff2"
font.save("source-han-sans-sc.woff2")
```

## 分发文件 SHA-256

```text
6f32da94d4f26e98cb6ccd97034d306aa38945322c816f54a93c7d15dc0905b8  inter-tight-latin-400.woff2
6c0019f88d5bc179f2c972998ed8c14e779254566da9081c5e29f364a0a0aeb6  inter-tight-latin-500.woff2
db1a039d03ed646ef6a899f9ff92bf2f6fe382a49f1b0992066e85caf88b5be9  inter-tight-latin-600.woff2
6835c0610590598e780b88324617bd72266d5017e9f2c2c327908231cf751053  source-han-sans-sc.woff2
```
