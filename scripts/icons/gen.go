//go:build ignore

// Command gen writes the app and tray icons under logo/icons/ from the
// project logo, logo/bracket-creator.v2.jpeg (a navy mark on a cream square,
// no alpha). Run it from the repository root:
//
//	go run scripts/icons/gen.go          # write logo/icons/
//	go run scripts/icons/gen.go -check   # fail when logo/icons/ is out of date
//
// The outputs are committed, so a build never runs this script.
//
// What it writes:
//
//   - The app icons: the mark on the logo's cream square, as PNGs at the
//     usual sizes (the 256 px one for the Linux menu entry, the 1024 px one
//     for the macOS .icns, which the macOS packaging builds with sips and
//     iconutil) and app.ico, a PNG-in-ICO for the Windows program file, the
//     installer and the Start menu.
//   - The tray icons: the navy mark alone, cropped, with the cream made
//     transparent. tray.ico (Windows notification area) and tray.png (Linux
//     StatusNotifierItem) keep the navy and add a thin cream outline, so the
//     mark shows on a dark taskbar or panel as well as a light one;
//     tray-template.png is the same shape in black, with no outline, for the
//     macOS menu bar, which the system tints for light and dark mode (a
//     template image).
//
// The script is tagged ignore, so it is not part of any package and go mod
// tidy does not see its import of golang.org/x/image (already in the build
// list for another reason).
package main

import (
	"bytes"
	"encoding/binary"
	"errors"
	"flag"
	"fmt"
	"image"
	"image/color"
	stddraw "image/draw"
	"image/jpeg"
	"image/png"
	"math"
	"os"
	"path/filepath"
	"sort"
	"strings"

	"golang.org/x/image/draw"
)

// The mark's edges in the JPEG are anti-aliased and carry compression noise.
// A pixel's place on the line from cream to navy (0 is cream, 1 is navy) is
// mapped to its opacity so that noise near either end reads as fully cream or
// fully navy: below alphaLow is transparent, above alphaHigh is opaque.
const (
	alphaLow  = 0.10
	alphaHigh = 0.90
)

// The share of each side left empty around the mark: the app icon keeps some
// cream around it, the macOS tray icon uses as much of its small square as it
// can, and the outlined Windows and Linux tray icons keep the room their
// outline needs (see outlineRadius).
const (
	appPadding         = 0.10
	trayPadding        = 0.02
	trayOutlinePadding = 0.08
)

var (
	appPNGSizes  = []int{16, 32, 48, 64, 128, 256, 512, 1024}
	appICOSizes  = []int{16, 24, 32, 48, 64, 128, 256}
	trayICOSizes = []int{16, 20, 24, 32, 40, 48, 64}
)

const (
	// tray.png is read by the Linux tray host, which scales it to its panel.
	trayPNGSize = 64
	// The macOS menu bar draws the tray image at 16 by 16 points (systray
	// sets that size), so 32 px is its exact size on a Retina display.
	trayTemplateSize = 32
)

func main() {
	src := flag.String("src", "logo/bracket-creator.v2.jpeg", "the logo to read")
	out := flag.String("out", "logo/icons", "the folder to write the icons to")
	check := flag.Bool("check", false, "compare with the folder instead of writing it; exit 1 when they differ")
	flag.Parse()

	files, err := build(*src)
	if err != nil {
		fmt.Fprintln(os.Stderr, "icons:", err)
		os.Exit(1)
	}
	if *check {
		problems, err := compare(*out, files)
		if err != nil {
			fmt.Fprintln(os.Stderr, "icons:", err)
			os.Exit(1)
		}
		if len(problems) > 0 {
			for _, p := range problems {
				fmt.Fprintln(os.Stderr, "icons:", p)
			}
			fmt.Fprintln(os.Stderr, "icons: run `go run scripts/icons/gen.go` and commit logo/icons/")
			os.Exit(1)
		}
		fmt.Printf("icons: %s is up to date (%d files)\n", *out, len(files))
		return
	}
	if err := write(*out, files); err != nil {
		fmt.Fprintln(os.Stderr, "icons:", err)
		os.Exit(1)
	}
	fmt.Printf("icons: wrote %d files to %s\n", len(files), *out)
}

// output is one file the script writes.
type output struct {
	name    string
	purpose string
	data    []byte
}

// logo is the source logo split into its two colours and an opacity mask.
type logo struct {
	cream, navy color.NRGBA
	mask        *image.Alpha    // how navy each pixel is, 0 to 255
	bounds      image.Rectangle // the mark's extent inside mask
}

func build(srcPath string) ([]output, error) {
	lg, err := readLogo(srcPath)
	if err != nil {
		return nil, err
	}
	appMask := lg.squareAround(appPadding)
	trayMask := lg.squareAround(trayPadding)
	trayOutlineMask := lg.squareAround(trayOutlinePadding)

	var files []output
	appBySize := map[int]*image.NRGBA{}
	appImage := func(size int) *image.NRGBA {
		if img, ok := appBySize[size]; ok {
			return img
		}
		img := lg.compose(scaleMask(appMask, size), &lg.cream, lg.navy)
		appBySize[size] = img
		return img
	}
	for _, size := range appPNGSizes {
		data, err := encodePNG(appImage(size))
		if err != nil {
			return nil, err
		}
		files = append(files, output{
			name:    fmt.Sprintf("app-%d.png", size),
			purpose: appPNGPurpose(size),
			data:    data,
		})
	}
	var appICO []*image.NRGBA
	for _, size := range appICOSizes {
		appICO = append(appICO, appImage(size))
	}
	ico, err := encodeICO(appICO)
	if err != nil {
		return nil, err
	}
	files = append(files, output{
		name:    "app.ico",
		purpose: "Windows program file, installer and Start-menu entry (" + sizeList(appICOSizes) + ", PNG-in-ICO)",
		data:    ico,
	})

	var trayICO []*image.NRGBA
	for _, size := range trayICOSizes {
		trayICO = append(trayICO, lg.outlined(scaleMask(trayOutlineMask, size)))
	}
	ico, err = encodeICO(trayICO)
	if err != nil {
		return nil, err
	}
	files = append(files, output{
		name:    "tray.ico",
		purpose: "Windows notification area: the navy mark with a cream outline, transparent background (" + sizeList(trayICOSizes) + ", PNG-in-ICO)",
		data:    ico,
	})
	data, err := encodePNG(lg.outlined(scaleMask(trayOutlineMask, trayPNGSize)))
	if err != nil {
		return nil, err
	}
	files = append(files, output{
		name:    "tray.png",
		purpose: fmt.Sprintf("Linux tray (StatusNotifierItem): the navy mark with a cream outline, transparent background (%d px)", trayPNGSize),
		data:    data,
	})
	data, err = encodePNG(lg.compose(scaleMask(trayMask, trayTemplateSize), nil, color.NRGBA{A: 0xff}))
	if err != nil {
		return nil, err
	}
	files = append(files, output{
		name:    "tray-template.png",
		purpose: fmt.Sprintf("macOS menu bar: the mark in black as a template image, which the system tints for light and dark mode (%d px, 16 pt at 2x)", trayTemplateSize),
		data:    data,
	})

	files = append(files, output{name: "README.md", data: readme(files)})
	return files, nil
}

func appPNGPurpose(size int) string {
	switch size {
	case 256:
		return "app icon; the Linux menu entry's icon"
	case 1024:
		return "app icon; the source of the macOS .icns (sips and iconutil)"
	default:
		return "app icon"
	}
}

func sizeList(sizes []int) string {
	parts := make([]string, len(sizes))
	for i, s := range sizes {
		parts[i] = fmt.Sprint(s)
	}
	return strings.Join(parts, ", ") + " px"
}

func readme(files []output) []byte {
	var b strings.Builder
	b.WriteString("# Icons\n\n")
	b.WriteString("Generated from `logo/bracket-creator.v2.jpeg` by `scripts/icons/gen.go`; do not edit by hand.\n")
	b.WriteString("Run `go run scripts/icons/gen.go` from the repository root to write them again,\n")
	b.WriteString("and `go run scripts/icons/gen.go -check` to see whether they are up to date.\n\n")
	b.WriteString("| File | Used for |\n|---|---|\n")
	for _, f := range files {
		fmt.Fprintf(&b, "| `%s` | %s |\n", f.name, f.purpose)
	}
	return []byte(b.String())
}

func readLogo(path string) (*logo, error) {
	f, err := os.Open(path)
	if err != nil {
		return nil, err
	}
	defer f.Close()
	decoded, err := jpeg.Decode(f)
	if err != nil {
		return nil, fmt.Errorf("decode %s: %w", path, err)
	}
	b := decoded.Bounds()
	rgba := image.NewNRGBA(image.Rect(0, 0, b.Dx(), b.Dy()))
	stddraw.Draw(rgba, rgba.Bounds(), decoded, b.Min, stddraw.Src)

	cream, err := borderAverage(rgba)
	if err != nil {
		return nil, err
	}
	navy, err := darkAverage(rgba, cream)
	if err != nil {
		return nil, err
	}

	// Each pixel's place on the line from cream to navy.
	dr := float64(navy.R) - float64(cream.R)
	dg := float64(navy.G) - float64(cream.G)
	db := float64(navy.B) - float64(cream.B)
	length2 := dr*dr + dg*dg + db*db
	mask := image.NewAlpha(rgba.Bounds())
	extent := image.Rectangle{}
	for y := 0; y < rgba.Rect.Dy(); y++ {
		for x := 0; x < rgba.Rect.Dx(); x++ {
			p := rgba.NRGBAAt(x, y)
			t := ((float64(p.R)-float64(cream.R))*dr +
				(float64(p.G)-float64(cream.G))*dg +
				(float64(p.B)-float64(cream.B))*db) / length2
			a := clamp01((t - alphaLow) / (alphaHigh - alphaLow))
			v := uint8(math.Round(a * 255))
			mask.SetAlpha(x, y, color.Alpha{A: v})
			if v >= 128 {
				extent = extent.Union(image.Rect(x, y, x+1, y+1))
			}
		}
	}
	if extent.Empty() {
		return nil, errors.New("the logo has no mark darker than its background")
	}
	return &logo{cream: cream, navy: navy, mask: mask, bounds: extent}, nil
}

// borderAverage is the logo's background colour: the mean of a band along its
// edges, where the JPEG holds cream only.
func borderAverage(img *image.NRGBA) (color.NRGBA, error) {
	w, h := img.Rect.Dx(), img.Rect.Dy()
	band := w / 32
	if band < 1 || h/32 < 1 {
		return color.NRGBA{}, errors.New("the logo is too small")
	}
	var r, g, b, n float64
	for y := 0; y < h; y++ {
		for x := 0; x < w; x++ {
			if x >= band && x < w-band && y >= band && y < h-band {
				continue
			}
			p := img.NRGBAAt(x, y)
			r += float64(p.R)
			g += float64(p.G)
			b += float64(p.B)
			n++
		}
	}
	return color.NRGBA{R: round8(r / n), G: round8(g / n), B: round8(b / n), A: 0xff}, nil
}

// darkAverage is the mark's colour: the median, channel by channel, of the
// pixels at least half as far from the background as the furthest one. That
// leaves out the anti-aliased edges, and the median keeps the JPEG's few
// near-black specks from darkening the navy.
func darkAverage(img *image.NRGBA, cream color.NRGBA) (color.NRGBA, error) {
	dist := func(p color.NRGBA) float64 {
		dr := float64(p.R) - float64(cream.R)
		dg := float64(p.G) - float64(cream.G)
		db := float64(p.B) - float64(cream.B)
		return math.Sqrt(dr*dr + dg*dg + db*db)
	}
	far := 0.0
	for y := 0; y < img.Rect.Dy(); y++ {
		for x := 0; x < img.Rect.Dx(); x++ {
			far = math.Max(far, dist(img.NRGBAAt(x, y)))
		}
	}
	if far < 64 {
		return color.NRGBA{}, errors.New("the logo has no mark darker than its background")
	}
	var rs, gs, bs []uint8
	for y := 0; y < img.Rect.Dy(); y++ {
		for x := 0; x < img.Rect.Dx(); x++ {
			p := img.NRGBAAt(x, y)
			if dist(p) < 0.5*far {
				continue
			}
			rs = append(rs, p.R)
			gs = append(gs, p.G)
			bs = append(bs, p.B)
		}
	}
	return color.NRGBA{R: median(rs), G: median(gs), B: median(bs), A: 0xff}, nil
}

func median(v []uint8) uint8 {
	sort.Slice(v, func(i, j int) bool { return v[i] < v[j] })
	return v[len(v)/2]
}

// squareAround copies the mark into a square mask centred on it, with padding
// as the share of each side left empty. Parts of the square outside the logo
// are transparent.
func (lg *logo) squareAround(padding float64) *image.Alpha {
	ext := lg.bounds
	longest := math.Max(float64(ext.Dx()), float64(ext.Dy()))
	side := int(math.Ceil(longest / (1 - 2*padding)))
	cx := float64(ext.Min.X+ext.Max.X) / 2
	cy := float64(ext.Min.Y+ext.Max.Y) / 2
	x0 := int(math.Round(cx - float64(side)/2))
	y0 := int(math.Round(cy - float64(side)/2))
	sq := image.NewAlpha(image.Rect(0, 0, side, side))
	stddraw.Draw(sq, sq.Bounds(), lg.mask, image.Pt(x0, y0), stddraw.Src)
	return sq
}

func scaleMask(mask *image.Alpha, size int) *image.Alpha {
	dst := image.NewAlpha(image.Rect(0, 0, size, size))
	draw.CatmullRom.Scale(dst, dst.Bounds(), mask, mask.Bounds(), draw.Src, nil)
	return dst
}

// compose paints ink through the mask. With a background the result is
// opaque (ink blended over it); without one the mask is the image's alpha.
func (lg *logo) compose(mask *image.Alpha, background *color.NRGBA, ink color.NRGBA) *image.NRGBA {
	img := image.NewNRGBA(mask.Rect)
	for y := mask.Rect.Min.Y; y < mask.Rect.Max.Y; y++ {
		for x := mask.Rect.Min.X; x < mask.Rect.Max.X; x++ {
			a := mask.AlphaAt(x, y).A
			if background == nil {
				img.SetNRGBA(x, y, color.NRGBA{R: ink.R, G: ink.G, B: ink.B, A: a})
				continue
			}
			f := float64(a) / 255
			img.SetNRGBA(x, y, color.NRGBA{
				R: round8(float64(background.R)*(1-f) + float64(ink.R)*f),
				G: round8(float64(background.G)*(1-f) + float64(ink.G)*f),
				B: round8(float64(background.B)*(1-f) + float64(ink.B)*f),
				A: 0xff,
			})
		}
	}
	return img
}

// outlineRadius is the width in pixels of the outline around a size by size
// tray icon: one sixteenth of the side, at least one pixel, which fits inside
// the room trayOutlinePadding leaves.
func outlineRadius(size int) int {
	return max(1, size/16)
}

// outlined paints the navy mark with a cream outline around it. The mask
// holds the mark's alpha; the outline is every pixel within outlineRadius of
// it, as wide as the mark's edge is soft. The result is transparent beyond the
// outline, so the icon reads on a dark panel (the cream) and a light one (the
// navy).
func (lg *logo) outlined(mask *image.Alpha) *image.NRGBA {
	r := outlineRadius(mask.Rect.Dx())
	img := image.NewNRGBA(mask.Rect)
	for y := mask.Rect.Min.Y; y < mask.Rect.Max.Y; y++ {
		for x := mask.Rect.Min.X; x < mask.Rect.Max.X; x++ {
			reach := uint8(0)
			for dy := -r; dy <= r; dy++ {
				for dx := -r; dx <= r; dx++ {
					if dx*dx+dy*dy <= r*r {
						reach = max(reach, mask.AlphaAt(x+dx, y+dy).A)
					}
				}
			}
			if reach == 0 {
				continue
			}
			f := float64(mask.AlphaAt(x, y).A) / float64(reach)
			img.SetNRGBA(x, y, color.NRGBA{
				R: round8(float64(lg.cream.R)*(1-f) + float64(lg.navy.R)*f),
				G: round8(float64(lg.cream.G)*(1-f) + float64(lg.navy.G)*f),
				B: round8(float64(lg.cream.B)*(1-f) + float64(lg.navy.B)*f),
				A: reach,
			})
		}
	}
	return img
}

func encodePNG(img image.Image) ([]byte, error) {
	var buf bytes.Buffer
	enc := png.Encoder{CompressionLevel: png.BestCompression}
	if err := enc.Encode(&buf, img); err != nil {
		return nil, err
	}
	return buf.Bytes(), nil
}

// encodeICO writes an ICO whose every image is a PNG (supported by Windows
// since Vista), smallest first.
func encodeICO(images []*image.NRGBA) ([]byte, error) {
	pngs := make([][]byte, len(images))
	for i, img := range images {
		if img.Rect.Dx() > 256 || img.Rect.Dy() > 256 {
			return nil, fmt.Errorf("an ICO image is at most 256 px, not %d", img.Rect.Dx())
		}
		data, err := encodePNG(img)
		if err != nil {
			return nil, err
		}
		pngs[i] = data
	}
	var buf bytes.Buffer
	le := binary.LittleEndian
	header := []uint16{0, 1, uint16(len(images))} // reserved, type icon, count
	if err := binary.Write(&buf, le, header); err != nil {
		return nil, err
	}
	offset := 6 + 16*len(images)
	for i, img := range images {
		entry := struct {
			Width, Height, Colours, Reserved uint8
			Planes, BitCount                 uint16
			Size, Offset                     uint32
		}{
			Width:    uint8(img.Rect.Dx() % 256), // 0 means 256
			Height:   uint8(img.Rect.Dy() % 256),
			Planes:   1,
			BitCount: 32,
			Size:     uint32(len(pngs[i])),
			Offset:   uint32(offset),
		}
		if err := binary.Write(&buf, le, entry); err != nil {
			return nil, err
		}
		offset += len(pngs[i])
	}
	for _, data := range pngs {
		buf.Write(data)
	}
	return buf.Bytes(), nil
}

// decodeICO returns the PNG images of an ICO written by encodeICO.
func decodeICO(data []byte) ([][]byte, error) {
	if len(data) < 6 || binary.LittleEndian.Uint16(data[2:]) != 1 {
		return nil, errors.New("not an ICO file")
	}
	count := int(binary.LittleEndian.Uint16(data[4:]))
	if len(data) < 6+16*count {
		return nil, errors.New("ICO directory is cut short")
	}
	images := make([][]byte, count)
	for i := 0; i < count; i++ {
		e := data[6+16*i:]
		size := int(binary.LittleEndian.Uint32(e[8:]))
		offset := int(binary.LittleEndian.Uint32(e[12:]))
		if offset < 0 || size < 0 || offset+size > len(data) {
			return nil, errors.New("ICO image runs past the end of the file")
		}
		images[i] = data[offset : offset+size]
	}
	return images, nil
}

func write(dir string, files []output) error {
	if err := os.MkdirAll(dir, 0o755); err != nil {
		return err
	}
	for _, f := range files {
		if err := os.WriteFile(filepath.Join(dir, f.name), f.data, 0o644); err != nil {
			return err
		}
	}
	return nil
}

// compare lists how dir differs from files. Images are compared by their
// pixels when their bytes differ, so a Go release that compresses PNGs
// differently does not count as a change.
func compare(dir string, files []output) ([]string, error) {
	var problems []string
	want := map[string]bool{}
	for _, f := range files {
		want[f.name] = true
		have, err := os.ReadFile(filepath.Join(dir, f.name))
		if errors.Is(err, os.ErrNotExist) {
			problems = append(problems, f.name+" is missing")
			continue
		}
		if err != nil {
			return nil, err
		}
		same, err := sameContent(f.name, have, f.data)
		if err != nil {
			return nil, fmt.Errorf("%s: %w", f.name, err)
		}
		if !same {
			problems = append(problems, f.name+" is out of date")
		}
	}
	entries, err := os.ReadDir(dir)
	if err != nil && !errors.Is(err, os.ErrNotExist) {
		return nil, err
	}
	var extra []string
	for _, e := range entries {
		if !want[e.Name()] {
			extra = append(extra, e.Name()+" is not written by the script")
		}
	}
	sort.Strings(extra)
	return append(problems, extra...), nil
}

func sameContent(name string, have, want []byte) (bool, error) {
	if bytes.Equal(have, want) {
		return true, nil
	}
	switch filepath.Ext(name) {
	case ".png":
		return samePixels(have, want), nil
	case ".ico":
		h, err := decodeICO(have)
		if err != nil {
			return false, nil
		}
		w, err := decodeICO(want)
		if err != nil {
			return false, err
		}
		if len(h) != len(w) {
			return false, nil
		}
		for i := range h {
			if !bytes.Equal(h[i], w[i]) && !samePixels(h[i], w[i]) {
				return false, nil
			}
		}
		return true, nil
	default:
		return false, nil
	}
}

func samePixels(a, b []byte) bool {
	ia, err := png.Decode(bytes.NewReader(a))
	if err != nil {
		return false
	}
	ib, err := png.Decode(bytes.NewReader(b))
	if err != nil {
		return false
	}
	if ia.Bounds() != ib.Bounds() {
		return false
	}
	r := ia.Bounds()
	for y := r.Min.Y; y < r.Max.Y; y++ {
		for x := r.Min.X; x < r.Max.X; x++ {
			if color.NRGBAModel.Convert(ia.At(x, y)) != color.NRGBAModel.Convert(ib.At(x, y)) {
				return false
			}
		}
	}
	return true
}

func clamp01(v float64) float64 { return math.Max(0, math.Min(1, v)) }

func round8(v float64) uint8 { return uint8(math.Max(0, math.Min(255, math.Round(v)))) }
