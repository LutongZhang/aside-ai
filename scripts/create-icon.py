from pathlib import Path
import sys
import subprocess

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / ".icon-deps"))
from PIL import Image, ImageDraw, ImageFont

root = Path(__file__).resolve().parent.parent
iconset = root / "desktop" / "Aside.iconset"
iconset.mkdir(parents=True, exist_ok=True)
image = Image.new("RGBA", (1024, 1024), (0, 0, 0, 0))
draw = ImageDraw.Draw(image)
draw.rounded_rectangle((42, 42, 982, 982), radius=205, fill="#f4f4f1", outline="#e5e5df", width=3)
font = ImageFont.truetype("/System/Library/Fonts/Supplemental/Georgia.ttf", 705)
draw.text((244, 53), "a", font=font, fill="#262825")
draw.ellipse((692, 624, 785, 717), fill="#94a17d")
for size in (16, 32, 128, 256, 512):
    for scale in (1, 2):
        name = f"icon_{size}x{size}" + ("@2x" if scale == 2 else "") + ".png"
        image.resize((size * scale, size * scale), Image.Resampling.LANCZOS).save(iconset / name)
image.save(root / "desktop" / "icon.png")
subprocess.run(["/usr/bin/iconutil", "-c", "icns", str(iconset), "-o", str(root / "desktop" / "icon.icns")], check=True)
print("Created desktop/icon.icns")
