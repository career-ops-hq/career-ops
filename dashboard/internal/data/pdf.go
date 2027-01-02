package data

import (
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strconv"
	"strings"

	"github.com/santifer/career-ops/dashboard/internal/model"
)

// PDFManifestEntry is one row of data/pdf-index.tsv, written by
// generate-pdf.mjs each time a PDF is produced. ReportNumber may be empty
// for PDFs generated without --report; those rows still help the glob
// matcher via their recorded paths.
type PDFManifestEntry struct {
	ReportNumber string
	PDFPath      string // relative to the career-ops root
	HTMLPath     string // relative to the career-ops root, "" if unknown
	Format       string // "letter" or "a4"
	Date         string // YYYY-MM-DD generation date
}

// PDFManifest indexes manifest entries by normalized report number (leading
// zeros stripped, so "008" and "8" collide deliberately). Rows without a
// report number are not indexed (the glob path covers them).
type PDFManifest map[string]PDFManifestEntry

// IsSafeRepoRelativePath returns true iff p is a non-empty, non-absolute path
// with no ".." traversal components. Used to reject crafted TSV rows and
// report-supplied paths before they reach dashboard open/regenerate flows.
func IsSafeRepoRelativePath(p string) bool {
	raw := strings.TrimSpace(p)
	if raw == "" || strings.HasPrefix(raw, "/") || strings.HasPrefix(raw, "\\") || strings.ContainsRune(raw, '\x00') {
		return false
	}
	if len(raw) >= 2 && ((raw[0] >= 'a' && raw[0] <= 'z') || (raw[0] >= 'A' && raw[0] <= 'Z')) && raw[1] == ':' {
		return false
	}
	p = filepath.Clean(filepath.FromSlash(raw))
	if p == "." || p == "" {
		return false
	}
	if filepath.IsAbs(p) || filepath.VolumeName(p) != "" {
		return false
	}
	if p == ".." || strings.HasPrefix(p, ".."+string(filepath.Separator)) {
		return false
	}
	return true
}

// normalizeReportKey strips leading zeros so the zero-padded report-link
// form ("008") and the unpadded tracker-# form ("8") key identically.
func normalizeReportKey(s string) string {
	s = strings.TrimSpace(s)
	trimmed := strings.TrimLeft(s, "0")
	if trimmed == "" && s != "" {
		return "0"
	}
	return trimmed
}

// Lookup finds the manifest entry for an application by its report-link
// number (the NNN in reports/NNN-….md). The index is keyed by report number,
// and the tracker # column differs from it in real trackers, so a row with a
// report link is never looked up by its tracker #: row #15 on report 012 would
// get report 015's CV, which is another job's. Only a row with no report link
// falls back to the tracker #.
func (m PDFManifest) Lookup(app model.CareerApplication) (PDFManifestEntry, bool) {
	if key := normalizeReportKey(app.ReportNumber); key != "" {
		entry, ok := m[key]
		return entry, ok
	}
	if app.Number > 0 {
		if entry, ok := m[strconv.Itoa(app.Number)]; ok {
			return entry, true
		}
	}
	return PDFManifestEntry{}, false
}

// PDFWorkspaceRoot returns the workspace owning the selected tracker. Manifest
// artifact paths are relative to this root, even with an external index override.
// Derive it before resolving symlinks so linking only data/ does not relocate output/.
func PDFWorkspaceRoot(careerOpsPath string) string {
	return pdfWorkspaceRootForTracker(resolveTrackerPath(careerOpsPath))
}

func pdfWorkspaceRootForTracker(tracker string) string {
	root := filepath.Dir(tracker)
	if filepath.Base(root) == "data" {
		root = filepath.Dir(root)
	}
	return root
}

// resolvePDFIndexPath mirrors tracker-utils.mjs: an explicit override wins
// (relative to cwd), otherwise the index follows the tracker workspace.
func resolvePDFIndexPath(careerOpsPath string) string {
	if override := os.Getenv("CAREER_OPS_PDF_INDEX"); override != "" {
		return override
	}
	tracker := resolveTrackerPath(careerOpsPath)
	if canonical, err := canonicalPath(tracker); err == nil {
		tracker = canonical
	}
	return filepath.Join(pdfWorkspaceRootForTracker(tracker), "data", "pdf-index.tsv")
}

// LoadPDFEntriesByPath reads the selected PDF index and returns CV entries indexed
// by their relative PDF path. Unlike LoadPDFManifest, this includes rows that
// were generated without a --report flag. Later rows in the file win.
func LoadPDFEntriesByPath(careerOpsPath string) map[string]PDFManifestEntry {
	byPath := make(map[string]PDFManifestEntry)
	raw, err := os.ReadFile(resolvePDFIndexPath(careerOpsPath))
	if err != nil {
		return byPath
	}
	for _, line := range strings.Split(string(raw), "\n") {
		line = strings.TrimRight(line, "\r")
		if line == "" || strings.HasPrefix(line, "#") {
			continue
		}
		fields := strings.Split(line, "\t")
		if len(fields) < 2 {
			continue
		}
		// A report may have both a CV and a cover letter. Legacy rows without
		// the sixth kind column are CVs, matching find.mjs's reader contract.
		if len(fields) > 5 && strings.TrimSpace(fields[5]) == "cover" {
			continue
		}
		entry := PDFManifestEntry{
			ReportNumber: strings.TrimSpace(fields[0]),
			PDFPath:      strings.TrimSpace(fields[1]),
		}
		if entry.PDFPath == "" || !IsSafeRepoRelativePath(entry.PDFPath) {
			continue
		}
		if len(fields) > 2 {
			entry.HTMLPath = strings.TrimSpace(fields[2])
			if entry.HTMLPath != "" && !IsSafeRepoRelativePath(entry.HTMLPath) {
				entry.HTMLPath = ""
			}
		}
		if len(fields) > 3 {
			entry.Format = strings.TrimSpace(fields[3])
		}
		if len(fields) > 4 {
			entry.Date = strings.TrimSpace(fields[4])
		}
		byPath[entry.PDFPath] = entry
	}
	return byPath
}

// LoadPDFManifest reads the selected workspace's PDF index. A missing
// file is not an error — the manifest is optional and absent until the
// first generate-pdf.mjs run that writes it. Later rows win over earlier
// CV rows for the same report number, so regenerated PDFs supersede stale
// entries without any compaction step.
func LoadPDFManifest(careerOpsPath string) PDFManifest {
	manifest := make(PDFManifest)
	raw, err := os.ReadFile(resolvePDFIndexPath(careerOpsPath))
	if err != nil {
		return manifest
	}

	for _, line := range strings.Split(string(raw), "\n") {
		line = strings.TrimRight(line, "\r")
		if line == "" || strings.HasPrefix(line, "#") {
			continue
		}
		fields := strings.Split(line, "\t")
		if len(fields) < 2 {
			continue
		}
		if len(fields) > 5 && strings.TrimSpace(fields[5]) == "cover" {
			continue
		}
		entry := PDFManifestEntry{
			ReportNumber: strings.TrimSpace(fields[0]),
			PDFPath:      strings.TrimSpace(fields[1]),
		}
		if len(fields) > 2 {
			entry.HTMLPath = strings.TrimSpace(fields[2])
			if entry.HTMLPath != "" && !IsSafeRepoRelativePath(entry.HTMLPath) {
				entry.HTMLPath = ""
			}
		}
		if len(fields) > 3 {
			entry.Format = strings.TrimSpace(fields[3])
		}
		if len(fields) > 4 {
			entry.Date = strings.TrimSpace(fields[4])
		}
		if entry.ReportNumber == "" || entry.PDFPath == "" || !IsSafeRepoRelativePath(entry.PDFPath) {
			continue
		}
		manifest[normalizeReportKey(entry.ReportNumber)] = entry
	}
	return manifest
}

// rePDFDate extracts the trailing YYYY-MM-DD stamp from generated CV
// filenames (cv-{candidate}-{slug}-{date}.pdf) and their Canva exports.
var rePDFDate = regexp.MustCompile(`(\d{4}-\d{2}-\d{2})(?:-canva)?\.pdf$`)

// reOverflowDraft matches the sibling draft generate-pdf.mjs writes when a
// render runs over its page budget: {name}.overflow.pdf, then .overflow-2.pdf
// and so on when that name is taken. The draft is the version the budget
// rejected, kept for inspection only, and is never the PDF to open (#6377).
var reOverflowDraft = regexp.MustCompile(`\.overflow(-\d+)?\.pdf$`)

// ResolvePDFs returns candidate PDF paths (relative to careerOpsPath) for an
// application, best match first.
//
// Precedence:
//  1. Manifest entry for the application's report number, when the file
//     still exists. This is exact — generate-pdf.mjs recorded the linkage.
//  2. A CV of the same company with the application's own report number in its
//     name: output/cv-{candidate}-{NNN}-{company}-….pdf, or the naming standard
//     output/{NNN}-{company}-cv-{candidate}-{date}.pdf (#6667).
//  3. Filename match: output/cv-*.pdf whose name contains the kebab-cased
//     company at hyphen boundaries. This covers every PDF generated before
//     the manifest existed without matching a longer company's slug.
//     Multiple matches are all returned (newest first): one company can have
//     several role-variant CVs from the same day.
//
// 2 and 3 leave out a PDF that the manifest or its own name gives to another
// report: it was written for a different job at that company.
func ResolvePDFs(careerOpsPath string, app model.CareerApplication, manifest PDFManifest) []string {
	if entry, ok := manifest.Lookup(app); ok {
		if _, err := os.Stat(filepath.Join(careerOpsPath, filepath.FromSlash(entry.PDFPath))); err == nil {
			return []string{entry.PDFPath}
		}
	}

	slug := kebabCase(app.Company)
	if slug == "" {
		return nil
	}

	globbed, err := filepath.Glob(filepath.Join(careerOpsPath, "output", "*.pdf"))
	if err != nil {
		return nil
	}

	// Lookup found no file for this application, so a PDF that the manifest
	// lists under any key is another row's.
	indexed := make(map[string]bool, len(manifest))
	for _, entry := range manifest {
		indexed[entry.PDFPath] = true
	}
	report := normalizeReportKey(app.ReportNumber)
	// The report number before the company, up to 1999: from 2000 on it can't be
	// told from a year. slug is only a-z, 0-9 and hyphens.
	reNumbered := regexp.MustCompile(`-(1?\d{3})-(?:.*-)?` + slug + `-`)
	// Of the standard's variants, -ats is a copy to paste into forms, not the CV
	// to open.
	reStandard := regexp.MustCompile(`^(\d{3,})-` + slug + `-cv-.+-\d{4}-\d{2}-\d{2}(?:-canva)?\.pdf$`)

	var own, unnumbered []string
	for _, p := range globbed {
		base := strings.ToLower(filepath.Base(p))
		if reOverflowDraft.MatchString(base) {
			continue
		}
		number := reStandard.FindStringSubmatch(base)
		if number == nil {
			if !strings.HasPrefix(filepath.Base(p), "cv-") || !matchesCompanySlug(base, slug) {
				continue
			}
			number = reNumbered.FindStringSubmatch(base)
		}
		rel, err := filepath.Rel(careerOpsPath, p)
		if err != nil {
			continue
		}
		rel = filepath.ToSlash(rel)
		switch {
		case indexed[rel]:
		case number == nil:
			unnumbered = append(unnumbered, rel)
		case normalizeReportKey(number[1]) == report:
			own = append(own, rel)
		}
	}

	matches := own
	if len(matches) == 0 {
		matches = unnumbered
	}
	sortPDFsNewestFirst(careerOpsPath, matches)
	return matches
}

// matchesCompanySlug reports whether a generated CV filename contains the
// company as a complete hyphen-delimited segment. This still permits role
// variants (cv-…-anthropic-staff-ui-….pdf matches "anthropic") without letting
// a company prefix match a different company ("meta" must not match "metabase").
func matchesCompanySlug(base, slug string) bool {
	return strings.Contains(base, "-"+slug+"-")
}

// sortPDFsNewestFirst orders candidate paths by the date stamp embedded in
// the filename (descending), falling back to file mtime when the stamp is
// missing or equal. A regenerated CV from today therefore outranks last
// week's, and same-day variants get a stable mtime ordering. A Canva export
// comes after the plain CVs with the same stamp, whatever was written last.
func sortPDFsNewestFirst(careerOpsPath string, paths []string) {
	dateOf := func(p string) string {
		if m := rePDFDate.FindStringSubmatch(p); m != nil {
			return m[1]
		}
		return ""
	}
	mtimeOf := func(p string) int64 {
		info, err := os.Stat(filepath.Join(careerOpsPath, filepath.FromSlash(p)))
		if err != nil {
			return 0
		}
		return info.ModTime().UnixNano()
	}
	sort.SliceStable(paths, func(i, j int) bool {
		di, dj := dateOf(paths[i]), dateOf(paths[j])
		if di != dj {
			return di > dj
		}
		ci, cj := strings.HasSuffix(paths[i], "-canva.pdf"), strings.HasSuffix(paths[j], "-canva.pdf")
		if di != "" && ci != cj {
			return cj
		}
		return mtimeOf(paths[i]) > mtimeOf(paths[j])
	})
}

// kebabCase lowercases s and collapses every non-alphanumeric run into a
// single hyphen: "Monarch Money" → "monarch-money".
func kebabCase(s string) string {
	var b strings.Builder
	lastHyphen := true // suppress leading hyphen
	for _, r := range strings.ToLower(s) {
		isAlnum := (r >= 'a' && r <= 'z') || (r >= '0' && r <= '9')
		if isAlnum {
			b.WriteRune(r)
			lastHyphen = false
		} else if !lastHyphen {
			b.WriteByte('-')
			lastHyphen = true
		}
	}
	return strings.TrimRight(b.String(), "-")
}

// ResolveHTML returns the newest output/cv-*{companySlug}*.html for app and
// a companion PDF path derived from it (same base, .pdf extension). Returns
// ("","") when no matching HTML file is found. Used by the D handler to allow
// PDF generation for entries that have a tailored CV HTML but no prior PDF.
func ResolveHTML(careerOpsPath string, app model.CareerApplication) (htmlPath, pdfPath string) {
	slug := kebabCase(app.Company)
	if slug == "" {
		return "", ""
	}
	globbed, err := filepath.Glob(filepath.Join(careerOpsPath, "output", "cv-*.html"))
	if err != nil {
		return "", ""
	}
	var matches []string
	for _, p := range globbed {
		base := strings.ToLower(filepath.Base(p))
		if matchesCompanySlug(base, slug) {
			if rel, err := filepath.Rel(careerOpsPath, p); err == nil {
				matches = append(matches, filepath.ToSlash(rel))
			}
		}
	}
	if len(matches) == 0 {
		return "", ""
	}
	sortPDFsNewestFirst(careerOpsPath, matches)
	relHTML := matches[0]
	relPDF := strings.TrimSuffix(relHTML, ".html") + ".pdf"
	return relHTML, relPDF
}
