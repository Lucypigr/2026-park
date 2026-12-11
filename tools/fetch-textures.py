#!/usr/bin/env python3
"""
M08-B 外觀用 PBR 貼圖：從 ambientCG 下載 CC0 素材並轉換為專案使用的小尺寸 JPG。

  python3 tools/fetch-textures.py [輸出資料夾，預設 src/assets/textures]

需要 Pillow（pip install pillow）。下載的 zip 只解出需要的貼圖，暫存在系統暫存資料夾，結束後刪除。
所有素材皆為 CC0 1.0（https://docs.ambientcg.com/license/），來源與用途記錄於 src/assets/textures/LICENSE.md 與 README.md。

轉換方式：
  - *-color.jpg：原始色彩貼圖縮小到 512×512（sRGB）。
  - *-detail.jpg：灰階細節貼圖＝色彩貼圖的亮度重新對應到 0.72–1.0，再乘上材質顏色使用（同一張貼圖可用於不同主題配色，避免原始高飽和色）。
  - *-normal.jpg：OpenGL 法線貼圖縮小到 512×512（線性）。
"""
import io
import sys
import tempfile
import urllib.request
import zipfile
from pathlib import Path

from PIL import Image, ImageOps

SIZE = 512
QUALITY = 82
SOURCES = [
    # (ambientCG 素材 id, 輸出名稱, 產生的貼圖)
    ('Planks023A', 'dark-planks', ('color', 'normal')),
    ('PaintedWood001', 'painted-wood', ('detail',)),
    ('Metal055A', 'worn-metal', ('detail',)),
]


def fetch(asset: str) -> zipfile.ZipFile:
    url = f'https://ambientcg.com/get?file={asset}_1K-JPG.zip'
    req = urllib.request.Request(url, headers={'User-Agent': 'tiny-park-tycoon-asset-script'})
    with urllib.request.urlopen(req, timeout=120) as r:
        data = r.read()
    return zipfile.ZipFile(io.BytesIO(data))


def read(z: zipfile.ZipFile, asset: str, kind: str) -> Image.Image:
    name = f'{asset}_1K-JPG_{kind}.jpg'
    with tempfile.TemporaryDirectory() as tmp:
        z.extract(name, tmp)
        img = Image.open(Path(tmp) / name)
        img.load()
        return img


def detail(img: Image.Image) -> Image.Image:
    g = ImageOps.autocontrast(img.convert('L'), cutoff=1)
    return g.point(lambda v: round(255 * (0.72 + 0.28 * v / 255)))


def main() -> None:
    out = Path(sys.argv[1] if len(sys.argv) > 1 else 'src/assets/textures')
    out.mkdir(parents=True, exist_ok=True)
    for asset, name, kinds in SOURCES:
        z = fetch(asset)
        for kind in kinds:
            if kind == 'color':
                img = read(z, asset, 'Color').convert('RGB')
            elif kind == 'normal':
                img = read(z, asset, 'NormalGL').convert('RGB')
            else:
                img = detail(read(z, asset, 'Color'))
            img = img.resize((SIZE, SIZE), Image.LANCZOS)
            path = out / f'{name}-{kind}.jpg'
            img.save(path, quality=QUALITY, optimize=True, progressive=True)
            print(f'{asset} → {path} ({path.stat().st_size // 1024} KB)')


if __name__ == '__main__':
    main()
