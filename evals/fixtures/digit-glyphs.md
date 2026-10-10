`digit-glyphs.deflate` holds ten 56×80 grayscale glyphs, digits 0 through 9,
rendered from DejaVu Sans Mono at 64 px, origin (8, 0), black on white.
They are zlib-compressed in row-major order. The font license is retained in
`digit-glyphs.LICENSE`. Rasterizing once keeps evaluation images independent of
host fonts and avoids text metadata carrying the expected answer to a model.

Generated with Pillow `ImageFont.truetype("DejaVuSansMono.ttf", 64)` and
`ImageDraw.text((8, 0), digit, font=font, fill=0)` on an L-mode white image;
concatenate the ten `image.tobytes()` values and use `zlib.compress(bytes, 9)`.

SHA-256: `b8ff65e838a5f2ae59bc97478d77c02294d95997d9a74699dc5034020d3b1858`.
The earlier 3×5 glyph challenge remains available through `pixelImages: true`.
