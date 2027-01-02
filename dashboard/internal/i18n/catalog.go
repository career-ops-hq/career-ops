package i18n

import (
	"fmt"
	"math"
	"strings"
	"time"
)

// Catalog holds all localized UI strings, labels, table headers, and formats
// for the Go TUI Dashboard. It provides a static, zero-dependency translation architecture.
type Catalog struct {
	// Screen banners & general
	AppTitle       string
	OffersSummary  string
	NoOffersMatch  string
	LoadingPreview string

	// Tabs & filters
	TabAll         string
	TabEvaluated   string
	TabSpeculative string
	TabApplied     string
	TabInterview   string
	TabResponded   string
	TabAssessment  string
	TabTop         string
	TabSkip        string
	TabRejected    string
	TabDiscarded   string
	TabOther       string

	// Table column headers
	ColFit      string
	ColDate     string
	ColCompany  string
	ColRole     string
	ColStatus   string
	ColLocation string
	ColPay      string
	ColPosted   string
	ColLast     string

	// Preview labels
	LabelLoc     string
	LabelPay     string
	LabelLast    string
	LabelRemote  string
	LabelOutcome string

	// Work modes
	ModeRemote     string
	ModeRemoteFlex string
	ModeHybrid     string
	ModeFull       string

	// Progress screen
	ProgressTitle   string
	ProgressSummary string
	FunnelTitle     string
	ScoresTitle     string
	RatesTitle      string
	WeeklyTitle     string
	ActiveInfo      string

	// Stats screen
	StatsTitle             string
	StatsSummary           string
	StatsStrategicInsights string
	FitQualityDistribution string
	SeniorityMix           string
	QualityBreakdown       string
	MeetQualityBar         string
	SalaryBandDist         string
	ArchetypeTitle         string
	WorkModeTitle          string
	LocationTitle          string
	PayTitle               string
	ColArchetype           string
	ColCount               string
	ColAvgScore            string
	PayCount               string
	PayAvg                 string
	PayMedian              string
	PayMax                 string
	PaySourceSplit         string
	InsightVolumeFit       string
	InsightVolumePrimary   string
	InsightWorkMode        string
	InsightPayBenchmark    string

	// Seniority levels
	SeniorityExecutive      string
	SeniorityStaffPrincipal string
	SeniorityLeadManager    string
	SenioritySenior         string
	SeniorityMidLevel       string
	SeniorityJuniorEntry    string

	// Relative dates
	TimeToday     string
	TimeYesterday string
	TimeDaysAgo   string

	// Status display names
	StatusEvaluated   string
	StatusSpeculative string
	StatusApplied     string
	StatusResponded   string
	StatusAssessment  string
	StatusInterview   string
	StatusOffer       string
	StatusRejected    string
	StatusDiscarded   string
	StatusSkip        string
	StatusHired       string
	StatusOther       string

	// Additional UI strings
	NoData        string
	EmptyFile     string
	RateResponse  string
	RateInterview string
	RateOffer     string

	// Footer descriptions & hints
	HelpNav        string
	HelpTabs       string
	HelpSearch     string
	HelpSort       string
	HelpRefresh    string
	HelpReport     string
	HelpOpenURL    string
	HelpQueue      string
	HelpSkip       string
	HelpUndoSkip   string
	HelpRankRow    string
	HelpRankAll    string
	HelpOpenPDF    string
	HelpCopyPDF    string
	HelpRegenPDF   string
	HelpChange     string
	HelpColumns    string
	HelpView       string
	HelpProgress   string
	HelpStats      string
	HelpQuit       string
	HelpKeys       string
	HelpScroll     string
	HelpPage       string
	HelpTopEnd     string
	HelpLanguage   string
	HelpManifesto  string
	HelpBack       string
	HelpNavigate   string
	HelpToggle     string
	HelpClose      string
	HelpConfirm    string
	HelpCancel     string
	HelpFilterLive string
	HelpKeep       string
	HelpClear      string

	// Picker overlay titles & bar hints
	PickerChangeStatus string
	PickerColumnsTitle string
	SearchHintInput    string
	SearchHintNormal   string
	SearchMatching     string
	SortLabel          string
	ViewLabel          string
	ShownCount         string
	ColReport          string
	ColPDF             string

	// Sort & view modes
	SortScore    string
	SortDate     string
	SortCompany  string
	SortStatus   string
	SortLocation string
	SortPay      string
	SortLast     string
	SortPosted   string
	ViewGrouped  string
	ViewFlat     string

	// Inbox tab (#5269): the Pending rows of data/pipeline.md
	TabInbox               string
	ColRank                string
	SortRank               string
	LabelRank              string
	LabelURL               string
	InboxEmpty             string
	InboxNotRanked         string
	InboxSummary           string
	InboxNoWebURL          string
	InboxUnavailable       string
	InboxStatusQueued      string
	InboxStatusRunning     string
	InboxStatusPaused      string
	InboxStatusNeedsAnswer string
	InboxStatusFailed      string
	InboxStatusDone        string

	// Inbox `e`: queue the selected row in batch/batch-input.tsv (#5269)
	InboxQueueing         string
	InboxQueued           string
	InboxQueueFailed      string
	InboxQueueAlready     string
	InboxQueueRetryFailed string
	InboxQueueUnreadable  string
	InboxQueueNoWebURL    string

	// Inbox `x` and `u`: skip the selected row in data/pipeline.md, and undo
	// the last skip of the session (#5269)
	InboxSkipping       string
	InboxSkipped        string
	InboxSkipWarned     string
	InboxSkipUnchanged  string
	InboxSkipUnreadable string
	InboxSkipFailed     string
	InboxSkipNoWebURL   string
	InboxUndoNothing    string
	InboxUndoing        string
	InboxUndone         string
	InboxUndoWarned     string
	InboxUndoUnchanged  string
	InboxUndoGone       string
	InboxUndoFailed     string

	// Inbox `a` and `A`: rank the selected row, or the unranked rows, through
	// rank-pipeline.mjs after a `y` (#5269)
	InboxRankAskRow     string
	InboxRankAskAll     string
	InboxRankAskSome    string
	InboxRankCancelled  string
	InboxRanking        string
	InboxRankRunning    string
	InboxRankBusy       string
	InboxRankAlready    string
	InboxRankNone       string
	InboxRankFailed     string
	InboxRankNotPending string
	InboxRankedRow      string
	InboxRankNoScore    string
	InboxRankedAll      string
	InboxRankReadFailed string

	// Flash messages, labels and overlays
	FlashPDFRegenFailed     string
	FlashPDFRegenerated     string
	FlashOpenFailed         string
	FlashCopyPDFFailed      string
	FlashCopiedPDF          string
	FlashStatusFailed       string
	FlashStaleBoth          string
	FlashStaleHistory       string
	FlashStaleProfile       string
	FlashTrackerUnavailable string
	FlashNoURL              string
	FlashNoPDF              string
	FlashPDFPathFailed      string
	FlashNoSourceHTML       string
	FlashSourceHTMLMissing  string
	FlashRegenerating       string
	FlashStatFailed         string
	LabelArchetype          string
	LabelComp               string
	HiredCongrats           string
	HiredTitle              string
	HiredSubtitle           string
	HiredContinue           string
	HiredShareTitle         string
	HiredShareBody1         string
	HiredShareBody2         string
	HiredShareKeys          string
	HiredStatTitle          string
	HiredStatBody           string
	HiredStatRole           string
	HiredStatWeeks          string
	HiredStatPrivacy        string
	HiredStatKeys           string
	PickerOpenPDF           string
	DiscardReasonInput      string
	DiscardReasonInputHint  string
	DiscardReasonHeading    string
	DiscardPredicted        string
	DiscardOther            string
	HelpCoverLetter         string
}

// SortModeLabel returns the localized display label for a sort mode ("score", "date", etc.).
func (c *Catalog) SortModeLabel(mode string) string {
	switch strings.ToLower(strings.TrimSpace(mode)) {
	case "score":
		return c.SortScore
	case "date":
		return c.SortDate
	case "company":
		return c.SortCompany
	case "status":
		return c.SortStatus
	case "location":
		return c.SortLocation
	case "pay":
		return c.SortPay
	case "last":
		return c.SortLast
	case "posted":
		return c.SortPosted
	default:
		return mode
	}
}

// ViewModeLabel returns the localized display label for a view mode ("grouped" or "flat").
func (c *Catalog) ViewModeLabel(mode string) string {
	switch strings.ToLower(strings.TrimSpace(mode)) {
	case "grouped":
		return c.ViewGrouped
	case "flat":
		return c.ViewFlat
	default:
		return mode
	}
}

// StatusLabel returns the localized display label for a canonical status ID
// (interview, offer, hired, responded, assessment, applied, evaluated, skip,
// rejected, discarded).
func (c *Catalog) StatusLabel(norm string) string {
	switch strings.ToLower(strings.TrimSpace(norm)) {
	case "interview":
		return c.StatusInterview
	case "offer":
		return c.StatusOffer
	case "hired":
		return c.StatusHired
	case "responded":
		return c.StatusResponded
	case "assessment":
		return c.StatusAssessment
	case "applied":
		return c.StatusApplied
	case "evaluated":
		return c.StatusEvaluated
	case "speculative":
		return c.StatusSpeculative
	case "skip":
		return c.StatusSkip
	case "rejected":
		return c.StatusRejected
	case "discarded":
		return c.StatusDiscarded
	case "other":
		return c.StatusOther
	default:
		return norm
	}
}

// WorkModeLabel returns the localized display label for a derived work mode
// ("Remote", "RemoteFlex", "Hybrid", "Full").
func (c *Catalog) WorkModeLabel(mode string) string {
	switch mode {
	case "Remote":
		return c.ModeRemote
	case "RemoteFlex":
		return c.ModeRemoteFlex
	case "Hybrid":
		return c.ModeHybrid
	case "Full":
		return c.ModeFull
	default:
		return mode
	}
}

// NowFunc allows injecting a mock clock for testing.
var NowFunc = time.Now

// FormatTimeAgo renders an ISO date as a relative duration in calendar days using localized strings:
// "today", "yesterday", or "Nd ago" (or Turkish equivalents).
func (c *Catalog) FormatTimeAgo(dateStr string) string {
	t, err := time.ParseInLocation("2006-01-02", dateStr, time.Local)
	if err != nil {
		return dateStr
	}
	now := NowFunc()
	today := time.Date(now.Year(), now.Month(), now.Day(), 0, 0, 0, 0, time.Local)
	contactDay := time.Date(t.Year(), t.Month(), t.Day(), 0, 0, 0, 0, time.Local)
	days := int(math.Round(today.Sub(contactDay).Hours() / 24))
	switch {
	case days <= 0:
		return c.TimeToday
	case days == 1:
		return c.TimeYesterday
	default:
		return fmt.Sprintf(c.TimeDaysAgo, days)
	}
}

// PieChartSectionTitle formats a section title with the standard pie chart icon.
func PieChartSectionTitle(title string) string {
	return "🎯 " + title
}

// SeniorityLabel returns the localized display label for a seniority category.
func (c *Catalog) SeniorityLabel(s string) string {
	switch s {
	case "Executive":
		return c.SeniorityExecutive
	case "Staff / Principal":
		return c.SeniorityStaffPrincipal
	case "Lead / Manager":
		return c.SeniorityLeadManager
	case "Senior":
		return c.SenioritySenior
	case "Mid-Level":
		return c.SeniorityMidLevel
	case "Junior / Entry":
		return c.SeniorityJuniorEntry
	default:
		return s
	}
}

// En is the static English translation catalog.
var En = Catalog{
	// Screen banners & general
	AppTitle:       "CAREER PIPELINE",
	OffersSummary:  "%d offers | Avg %s/5",
	NoOffersMatch:  "No offers match this filter",
	LoadingPreview: "Loading preview...",

	// Tabs & filters
	TabAll:         "ALL",
	TabEvaluated:   "EVALUATED",
	TabSpeculative: "SPEC",
	TabApplied:     "APPLIED",
	TabInterview:   "INTERVIEW",
	TabResponded:   "RESPONDED",
	TabAssessment:  "ASSESSMENT",
	TabTop:         "TOP ≥4",
	TabSkip:        "SKIP",
	TabRejected:    "REJECTED",
	TabDiscarded:   "DISCARDED",
	TabOther:       "OTHER",

	// Table column headers
	ColFit:      "FIT",
	ColDate:     "DATE",
	ColCompany:  "COMPANY",
	ColRole:     "ROLE",
	ColStatus:   "STATUS",
	ColLocation: "LOCATION",
	ColPay:      "PAY",
	ColPosted:   "POSTED",
	ColLast:     "LAST",

	// Preview labels
	LabelLoc:     "Loc: ",
	LabelPay:     "Pay: ",
	LabelLast:    "Last contact: ",
	LabelRemote:  "Remote: ",
	LabelOutcome: "Outcome: ",

	// Work modes
	ModeRemote:     "Remote",
	ModeRemoteFlex: "Remote (flex)",
	ModeHybrid:     "Hybrid",
	ModeFull:       "On-site",

	// Progress screen
	ProgressTitle:   "SEARCH PROGRESS",
	ProgressSummary: "%d tracked | %s avg score",
	FunnelTitle:     "Pipeline Funnel",
	ScoresTitle:     "Score Distribution",
	RatesTitle:      "Conversion Rates",
	WeeklyTitle:     "Weekly Activity",
	ActiveInfo:      "%d active applications | %d total offers",

	// Stats screen
	StatsTitle:             "SEARCH STATS",
	StatsSummary:           "%d evaluated | %d archetypes",
	StatsStrategicInsights: "STRATEGIC INSIGHTS",
	FitQualityDistribution: "Fit Quality Distribution",
	SeniorityMix:           "Seniority Mix",
	QualityBreakdown:       "Quality Breakdown:",
	MeetQualityBar:         "✓ %.0f%% meet ≥4.0 bar",
	SalaryBandDist:         "Salary Band Distribution:",
	ArchetypeTitle:         "By Archetype",
	WorkModeTitle:          "By Work Mode",
	LocationTitle:          "By Location",
	PayTitle:               "Pay Range (posted top, $)",
	ColArchetype:           "ARCHETYPE",
	ColCount:               "COUNT",
	ColAvgScore:            "AVG FIT",
	PayCount:               "Data points: ",
	PayAvg:                 "Avg: ",
	PayMedian:              "Median: ",
	PayMax:                 "Max: ",
	PaySourceSplit:         "%d posted, %d estimated",
	InsightVolumeFit:       "Primary volume in %s (%d roles, %.0f%%) · Highest fit in %s (%.1f/5 avg fit)",
	InsightVolumePrimary:   "Primary archetype is %s (%d roles, %.0f%% of evaluated pipeline)",
	InsightWorkMode:        "Workplace distribution: %.0f%% of roles operate as %s",
	InsightPayBenchmark:    "Compensation benchmark: Median top pay is $%.0fK (peak $%.0fK) across %d data points",

	// Seniority levels
	SeniorityExecutive:      "Executive",
	SeniorityStaffPrincipal: "Staff / Principal",
	SeniorityLeadManager:    "Lead / Manager",
	SenioritySenior:         "Senior",
	SeniorityMidLevel:       "Mid-Level",
	SeniorityJuniorEntry:    "Junior / Entry",

	// Relative dates
	TimeToday:     "today",
	TimeYesterday: "yesterday",
	TimeDaysAgo:   "%dd ago",

	// Status display names
	StatusEvaluated:   "Evaluated",
	StatusSpeculative: "Speculative",
	StatusApplied:     "Applied",
	StatusResponded:   "Responded",
	StatusAssessment:  "Assessment",
	StatusInterview:   "Interview",
	StatusOffer:       "Offer",
	StatusRejected:    "Rejected",
	StatusDiscarded:   "Discarded",
	StatusSkip:        "SKIP",
	StatusHired:       "Hired",
	StatusOther:       "Other",

	// Additional UI strings
	NoData:        "No data",
	EmptyFile:     "(empty file)",
	RateResponse:  "Response Rate: ",
	RateInterview: "Interview Rate: ",
	RateOffer:     "Offer Rate: ",

	// Footer descriptions & hints
	HelpNav:        " nav  ",
	HelpTabs:       " tabs  ",
	HelpSearch:     " search  ",
	HelpSort:       " sort  ",
	HelpRefresh:    " refresh  ",
	HelpReport:     " report  ",
	HelpOpenURL:    " open URL  ",
	HelpQueue:      " queue  ",
	HelpSkip:       " skip  ",
	HelpUndoSkip:   " undo skip  ",
	HelpRankRow:    " rank  ",
	HelpRankAll:    " rank all  ",
	HelpOpenPDF:    " open PDF  ",
	HelpCopyPDF:    " copy PDF path  ",
	HelpRegenPDF:   " regen PDF  ",
	HelpChange:     " change  ",
	HelpColumns:    " columns  ",
	HelpView:       " view  ",
	HelpProgress:   " progress  ",
	HelpStats:      " stats  ",
	HelpQuit:       " quit",
	HelpKeys:       " keys  ",
	HelpScroll:     " scroll  ",
	HelpPage:       " page  ",
	HelpTopEnd:     " top/end  ",
	HelpLanguage:   " lang  ",
	HelpManifesto:  " manifesto  ",
	HelpBack:       " back",
	HelpNavigate:   " navigate  ",
	HelpToggle:     " toggle  ",
	HelpClose:      " close",
	HelpConfirm:    " confirm  ",
	HelpCancel:     " cancel",
	HelpFilterLive: " filter live  ",
	HelpKeep:       " keep  ",
	HelpClear:      " clear  ",

	// Picker overlay titles & bar hints
	PickerChangeStatus: "Change status:",
	PickerColumnsTitle: "─── Columns (SPACE toggle · ESC close) ───",
	SearchHintInput:    "   Enter: keep   Esc: cancel   Ctrl+U: clear",
	SearchHintNormal:   "   Esc: clear   /: edit",
	SearchMatching:     "  %d/%d matching",
	SortLabel:          "[Sort: %s]",
	ViewLabel:          "[View: %s]",
	ShownCount:         "%d shown",
	ColReport:          "RPT",
	ColPDF:             "PDF",

	// Sort & view modes
	SortScore:    "score",
	SortDate:     "date",
	SortCompany:  "company",
	SortStatus:   "status",
	SortLocation: "location",
	SortPay:      "pay",
	SortLast:     "last",
	SortPosted:   "posted",
	ViewGrouped:  "grouped",
	ViewFlat:     "flat",

	// Inbox tab
	TabInbox:               "INBOX",
	ColRank:                "RANK",
	SortRank:               "rank",
	LabelRank:              "Rank: ",
	LabelURL:               "URL: ",
	InboxEmpty:             "No pending rows in data/pipeline.md",
	InboxNotRanked:         "not ranked",
	InboxSummary:           "%d pending · %d not ranked",
	InboxNoWebURL:          "Not a web address, nothing opened: %s",
	InboxUnavailable:       "Inbox unavailable; showing previous rows: %s",
	InboxStatusQueued:      "Queued",
	InboxStatusRunning:     "Running",
	InboxStatusPaused:      "Paused",
	InboxStatusNeedsAnswer: "Needs answer",
	InboxStatusFailed:      "Failed",
	InboxStatusDone:        "Done",

	InboxQueueing:         "Queueing %s ...",
	InboxQueued:           "Queued. Run batch/batch-runner.sh to evaluate it: %s",
	InboxQueueFailed:      "Could not queue the row: %s",
	InboxQueueAlready:     "Already in the batch files, nothing queued: %s",
	InboxQueueRetryFailed: "Failed in the batch; retry with batch/batch-runner.sh --retry-failed: %s",
	InboxQueueUnreadable:  "Not queued: the URL must come first after \"- [ ] \" in data/pipeline.md: %s",
	InboxQueueNoWebURL:    "Not a web address, nothing queued: %s",

	InboxSkipping:       "Skipping %s ...",
	InboxSkipped:        "Skipped; u puts it back: %s",
	InboxSkipWarned:     "Skipped; u puts it back: %s — warning: %s",
	InboxSkipUnchanged:  "Already skipped in data/pipeline.md, nothing changed: %s",
	InboxSkipUnreadable: "Not skipped: the URL must come first after \"- [ ] \" in data/pipeline.md: %s",
	InboxSkipFailed:     "Could not skip the row: %s",
	InboxSkipNoWebURL:   "Not a web address, nothing skipped: %s",
	InboxUndoNothing:    "Nothing to undo: no row was skipped in this session",
	InboxUndoing:        "Putting back %s ...",
	InboxUndone:         "Back in the Inbox: %s",
	InboxUndoWarned:     "Back in the Inbox: %s — warning: %s",
	InboxUndoUnchanged:  "Not skipped any more, nothing to undo: %s",
	InboxUndoGone:       "Not put back: the row is no longer in the Pending section of data/pipeline.md: %s",
	InboxUndoFailed:     "Could not undo the skip; u tries again: %s",

	InboxRankAskRow:     "Rank this row with your agent CLI? Uses tokens. y: yes, other key: no",
	InboxRankAskAll:     "Rank %d row(s) with your agent CLI? Uses tokens. y: yes, other key: no",
	InboxRankAskSome:    "Rank the next %d rows with your agent CLI? Uses tokens. y: yes, other key: no",
	InboxRankCancelled:  "Cancelled, nothing ranked",
	InboxRanking:        "Ranking %d row(s) with your agent CLI ...",
	InboxRankRunning:    "ranking %d ...",
	InboxRankBusy:       "A rank is already running; wait for it to finish",
	InboxRankAlready:    "Already ranked, nothing to do: %s",
	InboxRankNone:       "Every row is ranked, nothing to do",
	InboxRankFailed:     "Could not rank: %s",
	InboxRankNotPending: "Not ranked: the URL must come first after \"- [ ] \" in data/pipeline.md, with no rank yet: %s",
	InboxRankedRow:      "Ranked %.1f/5: %s",
	InboxRankNoScore:    "No score came back; a tries again: %s",
	InboxRankedAll:      "Rank run finished; %d row(s) still not ranked",
	InboxRankReadFailed: "Ranking finished, but the Inbox could not be read: %s",

	// Flash messages, labels and overlays
	FlashPDFRegenFailed:     "PDF regeneration failed: ",
	FlashPDFRegenerated:     "PDF regenerated and opened: ",
	FlashOpenFailed:         "Could not open %s: %s",
	FlashCopyPDFFailed:      "Could not copy CV PDF path to clipboard: ",
	FlashCopiedPDF:          "Copied CV PDF path to clipboard: ",
	FlashStatusFailed:       "Could not update status: ",
	FlashStaleBoth:          "Progress and Stats use previous data: ",
	FlashStaleHistory:       "Status history unavailable; progress uses previous data: ",
	FlashStaleProfile:       "Profile unavailable; Stats use previous data: ",
	FlashTrackerUnavailable: "Tracker unavailable; showing previous applications: ",
	FlashNoURL:              "No URL found for this application",
	FlashNoPDF:              "No CV PDF found for this application — generate one with /career-ops pdf",
	FlashPDFPathFailed:      "Could not resolve CV PDF path: ",
	FlashNoSourceHTML:       "No source HTML found for this application — run /career-ops pdf first",
	FlashSourceHTMLMissing:  "Source HTML missing: ",
	FlashRegenerating:       "Regenerating PDF via generate-pdf.mjs — this takes a few seconds...",
	FlashStatFailed:         "Could not record anonymous stat: ",
	LabelArchetype:          "Archetype: ",
	LabelComp:               "Comp: ",
	HiredCongrats:           "🎉 CONGRATULATIONS! 🎉",
	HiredTitle:              "You landed the job!",
	HiredSubtitle:           "This moment belongs entirely to you. Celebrate the win!",
	HiredContinue:           "Press [ Enter ] to continue...",
	HiredShareTitle:         "Share your story? 🚀",
	HiredShareBody1:         "We'd love to hear your story on GitHub!",
	HiredShareBody2:         "Your story helps others in the community see what's possible.",
	HiredShareKeys:          "Press [ Y ] to open template in browser / [ N ] to skip",
	HiredStatTitle:          "Opt-in Anonymous Stat? 📊",
	HiredStatBody:           "Help us count community hires in the public README:",
	HiredStatRole:           "- Role: %s",
	HiredStatWeeks:          "- Weeks to hire: %d",
	HiredStatPrivacy:        "No names, no companies, and no salaries are shared.",
	HiredStatKeys:           "Press [ Y ] to opt-in / [ N ] to keep completely local",
	PickerOpenPDF:           "Open CV PDF:",
	DiscardReasonInput:      "─── Reason (type + Enter) ───────────────",
	DiscardReasonInputHint:  "Enter: confirm   Esc: back",
	DiscardReasonHeading:    "─── Discard reason (↑↓ navigate · Enter confirm · Esc skip) ─",
	DiscardPredicted:        "  ★ Predicted by agent:",
	DiscardOther:            "  ── Other options:",
	HelpCoverLetter:         " cover letter",
}

var Nb = Catalog{
	// Screen banners & general
	AppTitle:       "JOBBSØK",
	OffersSummary:  "%d stillinger | Snitt %s/5",
	NoOffersMatch:  "Ingen stillinger passer med dette filteret",
	LoadingPreview: "Laster forhåndsvisning...",

	// Tabs & filters
	TabAll:         "ALLE",
	TabEvaluated:   "VURDERT",
	TabSpeculative: "ÅPEN HENV.",
	TabApplied:     "SØKT",
	TabInterview:   "INTERVJU",
	TabResponded:   "SVAR",
	TabAssessment:  "TEST",
	TabTop:         "TOPP ≥4",
	TabSkip:        "DROPP",
	TabRejected:    "AVSLAG",
	TabDiscarded:   "FORKASTET",
	TabOther:       "ANNET",

	// Table column headers
	ColFit:      "MATCH",
	ColDate:     "DATO",
	ColCompany:  "BEDRIFT",
	ColRole:     "STILLING",
	ColStatus:   "STATUS",
	ColLocation: "STED",
	ColPay:      "LØNN",
	ColPosted:   "PUBLISERT",
	ColLast:     "SIST",

	// Preview labels
	LabelLoc:     "Sted: ",
	LabelPay:     "Lønn: ",
	LabelLast:    "Siste kontakt: ",
	LabelRemote:  "Hjemmekontor: ",
	LabelOutcome: "Utfall: ",

	// Work modes
	ModeRemote:     "Hjemmekontor",
	ModeRemoteFlex: "Hjemmekontor (fleks)",
	ModeHybrid:     "Hybrid",
	ModeFull:       "På kontoret",

	// Progress screen
	ProgressTitle:   "FREMDRIFT",
	ProgressSummary: "%d fulgt opp | %s i snitt",
	FunnelTitle:     "Søketrakt",
	ScoresTitle:     "Fordeling av score",
	RatesTitle:      "Konvertering",
	WeeklyTitle:     "Aktivitet per uke",
	ActiveInfo:      "%d aktive søknader | %d stillinger totalt",

	// Stats screen
	StatsTitle:             "STATISTIKK",
	StatsSummary:           "%d vurdert | %d arketyper",
	StatsStrategicInsights: "STRATEGISK INNSIKT",
	FitQualityDistribution: "Fordeling av match",
	SeniorityMix:           "Nivå",
	QualityBreakdown:       "Kvalitet:",
	MeetQualityBar:         "✓ %.0f%% når 4.0 eller mer",
	SalaryBandDist:         "Fordeling av lønnsnivå:",
	ArchetypeTitle:         "Per arketype",
	WorkModeTitle:          "Per arbeidsform",
	LocationTitle:          "Per sted",
	PayTitle:               "Lønnsspenn (oppgitt topp, $)",
	ColArchetype:           "ARKETYPE",
	ColCount:               "ANTALL",
	ColAvgScore:            "SNITT MATCH",
	PayCount:               "Datapunkter: ",
	PayAvg:                 "Snitt: ",
	PayMedian:              "Median: ",
	PayMax:                 "Maks: ",
	PaySourceSplit:         "%d oppgitt, %d anslått",
	InsightVolumeFit:       "Flest stillinger i %s (%d stillinger, %.0f%%) · Best match i %s (%.1f/5 i snitt)",
	InsightVolumePrimary:   "Viktigste arketype er %s (%d stillinger, %.0f%% av de vurderte)",
	InsightWorkMode:        "Arbeidsform: %.0f%% av stillingene er %s",
	InsightPayBenchmark:    "Lønn: median topplønn er $%.0fK (høyest $%.0fK) fra %d datapunkter",

	// Seniority levels
	SeniorityExecutive:      "Toppleder",
	SeniorityStaffPrincipal: "Spesialist / Principal",
	SeniorityLeadManager:    "Leder / Teamleder",
	SenioritySenior:         "Senior",
	SeniorityMidLevel:       "Erfaren",
	SeniorityJuniorEntry:    "Junior / Nyutdannet",

	// Relative dates
	TimeToday:     "i dag",
	TimeYesterday: "i går",
	TimeDaysAgo:   "for %d d siden",

	// Status display names
	StatusEvaluated:   "Vurdert",
	StatusSpeculative: "Åpen henvendelse",
	StatusApplied:     "Søkt",
	StatusResponded:   "Fått svar",
	StatusAssessment:  "Test",
	StatusInterview:   "Intervju",
	StatusOffer:       "Tilbud",
	StatusRejected:    "Avslag",
	StatusDiscarded:   "Forkastet",
	StatusSkip:        "DROPP",
	StatusHired:       "Ansatt",
	StatusOther:       "Annet",

	// Additional UI strings
	NoData:        "Ingen data",
	EmptyFile:     "(tom fil)",
	RateResponse:  "Svarprosent: ",
	RateInterview: "Intervjuprosent: ",
	RateOffer:     "Tilbudsprosent: ",

	// Footer descriptions & hints
	HelpNav:        " naviger  ",
	HelpTabs:       " faner  ",
	HelpSearch:     " søk  ",
	HelpSort:       " sorter  ",
	HelpRefresh:    " oppdater  ",
	HelpReport:     " rapport  ",
	HelpOpenURL:    " åpne lenke  ",
	HelpQueue:      " sett i kø  ",
	HelpSkip:       " dropp  ",
	HelpUndoSkip:   " angre dropp  ",
	HelpRankRow:    " ranger  ",
	HelpRankAll:    " ranger alle  ",
	HelpOpenPDF:    " åpne PDF  ",
	HelpCopyPDF:    " kopier PDF-sti  ",
	HelpRegenPDF:   " lag PDF på nytt  ",
	HelpChange:     " endre  ",
	HelpColumns:    " kolonner  ",
	HelpView:       " visning  ",
	HelpProgress:   " fremdrift  ",
	HelpStats:      " statistikk  ",
	HelpQuit:       " avslutt",
	HelpKeys:       " taster  ",
	HelpScroll:     " rull  ",
	HelpPage:       " side  ",
	HelpTopEnd:     " topp/bunn  ",
	HelpLanguage:   " språk  ",
	HelpManifesto:  " manifest  ",
	HelpBack:       " tilbake",
	HelpNavigate:   " naviger  ",
	HelpToggle:     " slå av/på  ",
	HelpClose:      " lukk",
	HelpConfirm:    " bekreft  ",
	HelpCancel:     " avbryt",
	HelpFilterLive: " filtrer mens du skriver  ",
	HelpKeep:       " behold  ",
	HelpClear:      " tøm  ",

	// Picker overlay titles & bar hints
	PickerChangeStatus: "Endre status:",
	PickerColumnsTitle: "─── Kolonner (MELLOMROM slå av/på · ESC lukk) ───",
	SearchHintInput:    "   Enter: behold   Esc: avbryt   Ctrl+U: tøm",
	SearchHintNormal:   "   Esc: tøm   /: rediger",
	SearchMatching:     "  %d/%d treff",
	SortLabel:          "[Sortering: %s]",
	ViewLabel:          "[Visning: %s]",
	ShownCount:         "%d vist",
	ColReport:          "RAPP",
	ColPDF:             "PDF",

	// Sort & view modes
	SortScore:    "score",
	SortDate:     "dato",
	SortCompany:  "bedrift",
	SortStatus:   "status",
	SortLocation: "sted",
	SortPay:      "lønn",
	SortLast:     "sist",
	SortPosted:   "publisert",
	ViewGrouped:  "gruppert",
	ViewFlat:     "flat",

	// Inbox tab
	TabInbox:               "INNBOKS",
	ColRank:                "RANG",
	SortRank:               "rang",
	LabelRank:              "Rang: ",
	LabelURL:               "Lenke: ",
	InboxEmpty:             "Ingen ventende rader i data/pipeline.md",
	InboxNotRanked:         "ikke rangert",
	InboxSummary:           "%d venter · %d ikke rangert",
	InboxNoWebURL:          "Ikke en nettadresse, ingenting ble åpnet: %s",
	InboxUnavailable:       "Innboksen kan ikke leses; viser forrige rader: %s",
	InboxStatusQueued:      "I kø",
	InboxStatusRunning:     "Kjører",
	InboxStatusPaused:      "På pause",
	InboxStatusNeedsAnswer: "Trenger svar",
	InboxStatusFailed:      "Feilet",
	InboxStatusDone:        "Ferdig",

	InboxQueueing:         "Setter %s i kø ...",
	InboxQueued:           "Satt i kø. Kjør batch/batch-runner.sh for å vurdere den: %s",
	InboxQueueFailed:      "Kunne ikke sette raden i kø: %s",
	InboxQueueAlready:     "Ligger allerede i batch-filene, ingenting satt i kø: %s",
	InboxQueueRetryFailed: "Feilet i batchen; prøv igjen med batch/batch-runner.sh --retry-failed: %s",
	InboxQueueUnreadable:  "Ikke satt i kø: lenken må stå først etter \"- [ ] \" i data/pipeline.md: %s",
	InboxQueueNoWebURL:    "Ikke en nettadresse, ingenting satt i kø: %s",

	InboxSkipping:       "Dropper %s ...",
	InboxSkipped:        "Droppet; u legger den tilbake: %s",
	InboxSkipWarned:     "Droppet; u legger den tilbake: %s — advarsel: %s",
	InboxSkipUnchanged:  "Allerede droppet i data/pipeline.md, ingenting endret: %s",
	InboxSkipUnreadable: "Ikke droppet: lenken må stå først etter \"- [ ] \" i data/pipeline.md: %s",
	InboxSkipFailed:     "Kunne ikke droppe raden: %s",
	InboxSkipNoWebURL:   "Ikke en nettadresse, ingenting droppet: %s",
	InboxUndoNothing:    "Ingenting å angre: ingen rad er droppet i denne økten",
	InboxUndoing:        "Legger tilbake %s ...",
	InboxUndone:         "Tilbake i innboksen: %s",
	InboxUndoWarned:     "Tilbake i innboksen: %s — advarsel: %s",
	InboxUndoUnchanged:  "Ikke droppet lenger, ingenting å angre: %s",
	InboxUndoGone:       "Ikke lagt tilbake: raden står ikke lenger under Pending i data/pipeline.md: %s",
	InboxUndoFailed:     "Kunne ikke angre droppingen; u prøver igjen: %s",

	InboxRankAskRow:     "Ranger denne raden med agent-CLI-en? Bruker tokens. y: ja, annen tast: nei",
	InboxRankAskAll:     "Ranger %d rad(er) med agent-CLI-en? Bruker tokens. y: ja, annen tast: nei",
	InboxRankAskSome:    "Ranger de neste %d radene med agent-CLI-en? Bruker tokens. y: ja, annen tast: nei",
	InboxRankCancelled:  "Avbrutt, ingenting rangert",
	InboxRanking:        "Rangerer %d rad(er) med agent-CLI-en ...",
	InboxRankRunning:    "rangerer %d ...",
	InboxRankBusy:       "En rangering kjører allerede; vent til den er ferdig",
	InboxRankAlready:    "Allerede rangert, ingenting å gjøre: %s",
	InboxRankNone:       "Alle rader er rangert, ingenting å gjøre",
	InboxRankFailed:     "Kunne ikke rangere: %s",
	InboxRankNotPending: "Ikke rangert: lenken må stå først etter \"- [ ] \" i data/pipeline.md, uten rang fra før: %s",
	InboxRankedRow:      "Rangert %.1f/5: %s",
	InboxRankNoScore:    "Ingen score kom tilbake; a prøver igjen: %s",
	InboxRankedAll:      "Rangeringen er ferdig; %d rad(er) er fortsatt ikke rangert",
	InboxRankReadFailed: "Rangeringen er ferdig, men innboksen kunne ikke leses: %s",

	// Flash messages, labels and overlays
	FlashPDFRegenFailed:     "Kunne ikke lage PDF på nytt: ",
	FlashPDFRegenerated:     "PDF laget på nytt og åpnet: ",
	FlashOpenFailed:         "Kunne ikke åpne %s: %s",
	FlashCopyPDFFailed:      "Kunne ikke kopiere stien til CV-PDF-en: ",
	FlashCopiedPDF:          "Stien til CV-PDF-en er kopiert: ",
	FlashStatusFailed:       "Kunne ikke oppdatere status: ",
	FlashStaleBoth:          "Fremdrift og Statistikk bruker forrige data: ",
	FlashStaleHistory:       "Statushistorikken kan ikke leses; fremdrift bruker forrige data: ",
	FlashStaleProfile:       "Profilen kan ikke leses; Statistikk bruker forrige data: ",
	FlashTrackerUnavailable: "Trackeren kan ikke leses; viser forrige søknader: ",
	FlashNoURL:              "Fant ingen lenke for denne søknaden",
	FlashNoPDF:              "Fant ingen CV-PDF for denne søknaden — lag en med /career-ops pdf",
	FlashPDFPathFailed:      "Kunne ikke finne stien til CV-PDF-en: ",
	FlashNoSourceHTML:       "Fant ingen HTML-kilde for denne søknaden — kjør /career-ops pdf først",
	FlashSourceHTMLMissing:  "HTML-kilden mangler: ",
	FlashRegenerating:       "Lager PDF på nytt med generate-pdf.mjs — det tar noen sekunder...",
	FlashStatFailed:         "Kunne ikke registrere anonym statistikk: ",
	LabelArchetype:          "Arketype: ",
	LabelComp:               "Lønn: ",
	HiredCongrats:           "🎉 GRATULERER! 🎉",
	HiredTitle:              "Du fikk jobben!",
	HiredSubtitle:           "Dette øyeblikket er ditt. Feir seieren!",
	HiredContinue:           "Trykk [ Enter ] for å fortsette...",
	HiredShareTitle:         "Vil du dele historien din? 🚀",
	HiredShareBody1:         "Vi vil gjerne høre historien din på GitHub!",
	HiredShareBody2:         "Historien din viser andre i fellesskapet hva som er mulig.",
	HiredShareKeys:          "Trykk [ Y ] for å åpne malen i nettleseren / [ N ] for å hoppe over",
	HiredStatTitle:          "Vil du bidra med anonym statistikk? 📊",
	HiredStatBody:           "Hjelp oss å telle ansettelser i fellesskapet i den offentlige README-en:",
	HiredStatRole:           "- Stilling: %s",
	HiredStatWeeks:          "- Uker til ansettelse: %d",
	HiredStatPrivacy:        "Ingen navn, bedrifter eller lønninger deles.",
	HiredStatKeys:           "Trykk [ Y ] for å bli med / [ N ] for å beholde alt lokalt",
	PickerOpenPDF:           "Åpne CV-PDF:",
	DiscardReasonInput:      "─── Grunn (skriv + Enter) ───────────────",
	DiscardReasonInputHint:  "Enter: bekreft   Esc: tilbake",
	DiscardReasonHeading:    "─── Grunn til å forkaste (↑↓ naviger · Enter bekreft · Esc hopp over) ─",
	DiscardPredicted:        "  ★ Foreslått av agenten:",
	DiscardOther:            "  ── Andre valg:",
	HelpCoverLetter:         " søknadsbrev",
}

// Tr is the static Turkish translation catalog.
var Tr = Catalog{
	// Screen banners & general
	AppTitle:       "KARİYER HATTI",
	OffersSummary:  "%d ilan | Ort %s/5",
	NoOffersMatch:  "Bu filtreye uyan ilan yok",
	LoadingPreview: "Önizleme yükleniyor...",

	// Tabs & filters
	TabAll:         "TÜMÜ",
	TabEvaluated:   "DEĞERLENDİRİLDİ",
	TabSpeculative: "SPEKÜLATİF",
	TabApplied:     "BAŞVURULDU",
	TabInterview:   "MÜLAKAT",
	TabResponded:   "YANIT VERİLDİ",
	TabAssessment:  "DEĞERLENDİRME",
	TabTop:         "EN İYİ ≥4",
	TabSkip:        "UYGUN DEĞİL",
	TabRejected:    "REDDEDİLDİ",
	TabDiscarded:   "İPTAL",
	TabOther:       "DİĞER",

	// Table column headers
	ColFit:      "UYUM",
	ColDate:     "TARİH",
	ColCompany:  "ŞİRKET",
	ColRole:     "POZİSYON",
	ColStatus:   "DURUM",
	ColLocation: "KONUM",
	ColPay:      "ÜCRET",
	ColPosted:   "YAYIN",
	ColLast:     "SON",

	// Preview labels
	LabelLoc:     "Konum: ",
	LabelPay:     "Ücret: ",
	LabelLast:    "Son iletişim: ",
	LabelRemote:  "Çalışma Şekli: ",
	LabelOutcome: "Sonuç: ",

	// Work modes
	ModeRemote:     "Uzaktan",
	ModeRemoteFlex: "Uzaktan (Esnek)",
	ModeHybrid:     "Hibrit",
	ModeFull:       "Ofiste",

	// Progress screen
	ProgressTitle:   "TAKİP İLERLEMESİ",
	ProgressSummary: "%d takipte | %s ort. puan",
	FunnelTitle:     "Pipeline Hunisi",
	ScoresTitle:     "Puan Dağılımı",
	RatesTitle:      "Dönüşüm Oranları",
	WeeklyTitle:     "Haftalık Aktivite",
	ActiveInfo:      "%d aktif başvuru | %d toplam teklif",

	// Stats screen
	StatsTitle:             "TAKİP İSTATİSTİKLERİ",
	StatsSummary:           "%d değerlendirildi | %d arketip",
	StatsStrategicInsights: "STRATEJİK İÇGÖRÜLER",
	FitQualityDistribution: "Uyum Kalitesi Dağılımı",
	SeniorityMix:           "Kıdem Dağılımı",
	QualityBreakdown:       "Kalite Dağılımı:",
	MeetQualityBar:         "✓ %%%.0f ≥4.0 barajını geçiyor",
	SalaryBandDist:         "Maaş Aralığı Dağılımı:",
	ArchetypeTitle:         "Arketipe Göre",
	WorkModeTitle:          "Çalışma Şekline Göre",
	LocationTitle:          "Konuma Göre",
	PayTitle:               "Ücret Aralığı (ilan üst sınırı, $)",
	ColArchetype:           "ARKETİP",
	ColCount:               "SAYI",
	ColAvgScore:            "ORT. UYUM",
	PayCount:               "Veri noktası: ",
	PayAvg:                 "Ort: ",
	PayMedian:              "Medyan: ",
	PayMax:                 "Maks: ",
	PaySourceSplit:         "%d ilan, %d tahmini",
	InsightVolumeFit:       "En yüksek hacim %s alanında (%d ilan, %%%.0f) · En yüksek uyum %s alanında (ort. %.1f/5)",
	InsightVolumePrimary:   "Ana arketip %s (%d ilan, değerlendirilen hattın %%%.0f'i)",
	InsightWorkMode:        "Çalışma yeri dağılımı: ilanların %%%.0f'i %s olarak çalışıyor",
	InsightPayBenchmark:    "Ücret karşılaştırması: medyan üst maaş $%.0fK (en yüksek $%.0fK) — %d veri noktası",

	// Seniority levels
	SeniorityExecutive:      "Yönetici",
	SeniorityStaffPrincipal: "Kıdemli Uzman / Lider",
	SeniorityLeadManager:    "Takım Lideri / Müdür",
	SenioritySenior:         "Kıdemli",
	SeniorityMidLevel:       "Orta Seviye",
	SeniorityJuniorEntry:    "Başlangıç / Giriş",

	// Relative dates
	TimeToday:     "bugün",
	TimeYesterday: "dün",
	TimeDaysAgo:   "%d gün önce",

	// Status display names
	StatusEvaluated:   "Değerlendirildi",
	StatusSpeculative: "Spekülatif",
	StatusApplied:     "Başvuruldu",
	StatusResponded:   "Yanıt Verildi",
	StatusAssessment:  "Değerlendirme",
	StatusInterview:   "Mülakat",
	StatusOffer:       "Teklif",
	StatusRejected:    "Reddedildi",
	StatusDiscarded:   "İptal Edildi",
	StatusSkip:        "Uygun Değil",
	StatusHired:       "İşe Alındı",
	StatusOther:       "Diğer",

	// Additional UI strings
	NoData:        "Veri yok",
	EmptyFile:     "(boş dosya)",
	RateResponse:  "Yanıt Oranı: ",
	RateInterview: "Mülakat Oranı: ",
	RateOffer:     "Teklif Oranı: ",

	// Footer descriptions & hints
	HelpNav:        " gezin  ",
	HelpTabs:       " sekmeler  ",
	HelpSearch:     " ara  ",
	HelpSort:       " sırala  ",
	HelpRefresh:    " yenile  ",
	HelpReport:     " rapor  ",
	HelpOpenURL:    " URL aç  ",
	HelpQueue:      " sıraya al  ",
	HelpSkip:       " atla  ",
	HelpUndoSkip:   " atlamayı geri al  ",
	HelpRankRow:    " puanla  ",
	HelpRankAll:    " tümünü puanla  ",
	HelpOpenPDF:    " PDF'i aç  ",
	HelpCopyPDF:    " PDF yolunu kopyala  ",
	HelpRegenPDF:   " PDF üret  ",
	HelpChange:     " durum  ",
	HelpColumns:    " sütunlar  ",
	HelpView:       " görünüm  ",
	HelpProgress:   " ilerleme  ",
	HelpStats:      " istatistik  ",
	HelpQuit:       " çıkış",
	HelpKeys:       " tuşlar  ",
	HelpScroll:     " kaydır  ",
	HelpPage:       " sayfa  ",
	HelpTopEnd:     " baş/son  ",
	HelpLanguage:   " dil  ",
	HelpManifesto:  " manifesto  ",
	HelpBack:       " geri",
	HelpNavigate:   " gezin  ",
	HelpToggle:     " değiştir  ",
	HelpClose:      " kapat",
	HelpConfirm:    " onayla  ",
	HelpCancel:     " iptal",
	HelpFilterLive: " canlı filtrele  ",
	HelpKeep:       " kaydet  ",
	HelpClear:      " temizle  ",

	// Picker overlay titles & bar hints
	PickerChangeStatus: "Durumu değiştir:",
	PickerColumnsTitle: "─── Sütunlar (SPACE değiştir · ESC kapat) ───",
	SearchHintInput:    "   Enter: kaydet   Esc: iptal   Ctrl+U: temizle",
	SearchHintNormal:   "   Esc: temizle   /: düzenle",
	SearchMatching:     "  %d/%d eşleşen",
	SortLabel:          "[Sırala: %s]",
	ViewLabel:          "[Görünüm: %s]",
	ShownCount:         "%d gösterilen",
	ColReport:          "RAP",
	ColPDF:             "PDF",

	// Sort & view modes
	SortScore:    "puan",
	SortDate:     "tarih",
	SortCompany:  "şirket",
	SortStatus:   "durum",
	SortLocation: "konum",
	SortPay:      "ücret",
	SortLast:     "son",
	SortPosted:   "yayın",
	ViewGrouped:  "gruplu",
	ViewFlat:     "düz",

	// Inbox tab
	TabInbox:               "GELEN",
	ColRank:                "SIRA",
	SortRank:               "sıra",
	LabelRank:              "Sıra: ",
	LabelURL:               "URL: ",
	InboxEmpty:             "data/pipeline.md içinde bekleyen satır yok",
	InboxNotRanked:         "sıralanmadı",
	InboxSummary:           "%d bekleyen · %d sıralanmadı",
	InboxNoWebURL:          "Web adresi değil, hiçbir şey açılmadı: %s",
	InboxUnavailable:       "Gelen kutusu okunamadı; önceki satırlar gösteriliyor: %s",
	InboxStatusQueued:      "Sırada",
	InboxStatusRunning:     "Çalışıyor",
	InboxStatusPaused:      "Duraklatıldı",
	InboxStatusNeedsAnswer: "Yanıt bekliyor",
	InboxStatusFailed:      "Başarısız",
	InboxStatusDone:        "Tamamlandı",

	InboxQueueing:         "Sıraya alınıyor: %s ...",
	InboxQueued:           "Sıraya alındı. Değerlendirmek için batch/batch-runner.sh çalıştırın: %s",
	InboxQueueFailed:      "Satır sıraya alınamadı: %s",
	InboxQueueAlready:     "Zaten toplu iş dosyalarında, sıraya alınmadı: %s",
	InboxQueueRetryFailed: "Toplu işte başarısız; batch/batch-runner.sh --retry-failed ile yeniden deneyin: %s",
	InboxQueueUnreadable:  "Sıraya alınmadı: data/pipeline.md içinde URL \"- [ ] \" ifadesinden hemen sonra gelmeli: %s",
	InboxQueueNoWebURL:    "Web adresi değil, sıraya alınmadı: %s",

	InboxSkipping:       "Atlanıyor: %s ...",
	InboxSkipped:        "Atlandı; u ile geri gelir: %s",
	InboxSkipWarned:     "Atlandı; u ile geri gelir: %s — uyarı: %s",
	InboxSkipUnchanged:  "data/pipeline.md içinde zaten atlanmış, değişiklik yok: %s",
	InboxSkipUnreadable: "Atlanmadı: data/pipeline.md içinde URL \"- [ ] \" ifadesinden hemen sonra gelmeli: %s",
	InboxSkipFailed:     "Satır atlanamadı: %s",
	InboxSkipNoWebURL:   "Web adresi değil, atlanmadı: %s",
	InboxUndoNothing:    "Geri alınacak bir şey yok: bu oturumda hiçbir satır atlanmadı",
	InboxUndoing:        "Geri getiriliyor: %s ...",
	InboxUndone:         "Yeniden gelen kutusunda: %s",
	InboxUndoWarned:     "Yeniden gelen kutusunda: %s — uyarı: %s",
	InboxUndoUnchanged:  "Artık atlanmış değil, geri alınacak bir şey yok: %s",
	InboxUndoGone:       "Geri getirilmedi: satır artık data/pipeline.md dosyasının Pending bölümünde değil: %s",
	InboxUndoFailed:     "Atlama geri alınamadı; u ile yeniden deneyin: %s",

	InboxRankAskRow:     "Bu satır ajan CLI'nizle puanlansın mı? Token harcar. y: evet, diğer: hayır",
	InboxRankAskAll:     "%d satır ajan CLI'nizle puanlansın mı? Token harcar. y: evet, diğer: hayır",
	InboxRankAskSome:    "Sonraki %d satır CLI'nizle puanlansın mı? Token harcar. y: evet, diğer: hayır",
	InboxRankCancelled:  "İptal edildi, hiçbir satır puanlanmadı",
	InboxRanking:        "%d satır ajan CLI'nizle puanlanıyor ...",
	InboxRankRunning:    "%d puanlanıyor ...",
	InboxRankBusy:       "Bir puanlama zaten sürüyor; bitmesini bekleyin",
	InboxRankAlready:    "Zaten puanlanmış, yapılacak bir şey yok: %s",
	InboxRankNone:       "Tüm satırlar puanlanmış, yapılacak bir şey yok",
	InboxRankFailed:     "Puanlanamadı: %s",
	InboxRankNotPending: "Puanlanmadı: URL, data/pipeline.md içinde \"- [ ] \" ifadesinden hemen sonra gelmeli ve henüz puanı olmamalı: %s",
	InboxRankedRow:      "Puanlandı %.1f/5: %s",
	InboxRankNoScore:    "Puan dönmedi; a ile yeniden deneyin: %s",
	InboxRankedAll:      "Puanlama bitti; %d satır hâlâ sıralanmadı",
	InboxRankReadFailed: "Puanlama bitti, ama Inbox okunamadı: %s",

	// Flash messages, labels and overlays
	FlashPDFRegenFailed:     "PDF yeniden oluşturulamadı: ",
	FlashPDFRegenerated:     "PDF yeniden oluşturuldu ve açıldı: ",
	FlashOpenFailed:         "%s açılamadı: %s",
	FlashCopyPDFFailed:      "CV PDF yolu panoya kopyalanamadı: ",
	FlashCopiedPDF:          "CV PDF yolu panoya kopyalandı: ",
	FlashStatusFailed:       "Durum güncellenemedi: ",
	FlashStaleBoth:          "İlerleme ve İstatistikler önceki verileri kullanıyor: ",
	FlashStaleHistory:       "Durum geçmişi kullanılamıyor; ilerleme önceki verileri kullanıyor: ",
	FlashStaleProfile:       "Profil kullanılamıyor; İstatistikler önceki verileri kullanıyor: ",
	FlashTrackerUnavailable: "Takip dosyası kullanılamıyor; önceki başvurular gösteriliyor: ",
	FlashNoURL:              "Bu başvuru için URL bulunamadı",
	FlashNoPDF:              "Bu başvuru için CV PDF bulunamadı — /career-ops pdf ile oluşturun",
	FlashPDFPathFailed:      "CV PDF yolu çözümlenemedi: ",
	FlashNoSourceHTML:       "Bu başvuru için kaynak HTML bulunamadı — önce /career-ops pdf çalıştırın",
	FlashSourceHTMLMissing:  "Kaynak HTML eksik: ",
	FlashRegenerating:       "PDF generate-pdf.mjs ile yeniden oluşturuluyor — birkaç saniye sürer...",
	FlashStatFailed:         "Anonim istatistik kaydedilemedi: ",
	LabelArchetype:          "Arketip: ",
	LabelComp:               "Ücret: ",
	HiredCongrats:           "🎉 TEBRİKLER! 🎉",
	HiredTitle:              "İşi aldın!",
	HiredSubtitle:           "Bu an tamamen senin. Zaferini kutla!",
	HiredContinue:           "Devam etmek için [ Enter ] tuşuna bas...",
	HiredShareTitle:         "Hikayeni paylaşır mısın? 🚀",
	HiredShareBody1:         "Hikayeni GitHub'da duymayı çok isteriz!",
	HiredShareBody2:         "Hikayen topluluktaki diğer kişilere neyin mümkün olduğunu gösterir.",
	HiredShareKeys:          "Şablonu tarayıcıda açmak için [ Y ] / atlamak için [ N ]",
	HiredStatTitle:          "Anonim istatistiğe katılmak ister misin? 📊",
	HiredStatBody:           "Genel README'deki topluluk işe alımlarını saymamıza yardım et:",
	HiredStatRole:           "- Rol: %s",
	HiredStatWeeks:          "- İşe alım süresi (hafta): %d",
	HiredStatPrivacy:        "İsim, şirket veya maaş paylaşılmaz.",
	HiredStatKeys:           "Katılmak için [ Y ] / tamamen yerel tutmak için [ N ]",
	PickerOpenPDF:           "CV PDF aç:",
	DiscardReasonInput:      "─── Neden (yaz + Enter) ───────────────",
	DiscardReasonInputHint:  "Enter: onayla   Esc: geri",
	DiscardReasonHeading:    "─── Eleme nedeni (↑↓ gezin · Enter onayla · Esc atla) ─",
	DiscardPredicted:        "  ★ Ajanın tahmini:",
	DiscardOther:            "  ── Diğer seçenekler:",
	HelpCoverLetter:         " ön yazı",
}

// Es is the static Spanish translation catalog.
var Es = Catalog{
	// Screen banners & general
	AppTitle:       "FLUJO DE CARRERA",
	OffersSummary:  "%d ofertas | Prom %s/5",
	NoOffersMatch:  "Ninguna oferta coincide con este filtro",
	LoadingPreview: "Cargando vista previa...",

	// Tabs & filters
	TabAll:         "TODAS",
	TabEvaluated:   "EVALUADAS",
	TabSpeculative: "ESPECULATIVAS",
	TabApplied:     "APLICADAS",
	TabInterview:   "ENTREVISTA",
	TabResponded:   "RESPONDIDAS",
	TabAssessment:  "PRUEBA",
	TabTop:         "TOP ≥4",
	TabSkip:        "OMITIR",
	TabRejected:    "RECHAZADAS",
	TabDiscarded:   "DESCARTADAS",
	TabOther:       "OTRAS",

	// Table column headers
	ColFit:      "AJUSTE",
	ColDate:     "FECHA",
	ColCompany:  "EMPRESA",
	ColRole:     "PUESTO",
	ColStatus:   "ESTADO",
	ColLocation: "UBICACIÓN",
	ColPay:      "SALARIO",
	ColPosted:   "PUBLIC.",
	ColLast:     "ÚLTIMO",

	// Preview labels
	LabelLoc:     "Ubic: ",
	LabelPay:     "Salario: ",
	LabelLast:    "Último contacto: ",
	LabelRemote:  "Remoto: ",
	LabelOutcome: "Resultado: ",

	// Work modes
	ModeRemote:     "Remoto",
	ModeRemoteFlex: "Remoto (Flex)",
	ModeHybrid:     "Híbrido",
	ModeFull:       "Presencial",

	// Progress screen
	ProgressTitle:   "PROGRESO DE BÚSQUEDA",
	ProgressSummary: "%d en seguimiento | %s puntuación media",
	FunnelTitle:     "Embudo del proceso",
	ScoresTitle:     "Distribución de puntuaciones",
	RatesTitle:      "Tasas de conversión",
	WeeklyTitle:     "Actividad semanal",
	ActiveInfo:      "%d solicitudes activas | %d ofertas totales",

	// Stats screen
	StatsTitle:             "ESTADÍSTICAS DE BÚSQUEDA",
	StatsSummary:           "%d evaluadas | %d arquetipos",
	StatsStrategicInsights: "INSIGHTS ESTRATÉGICOS",
	FitQualityDistribution: "Distribución de Calidad de Ajuste",
	SeniorityMix:           "Mix de Antigüedad",
	QualityBreakdown:       "Desglose de Calidad:",
	MeetQualityBar:         "✓ %.0f%% supera el umbral de ≥4.0",
	SalaryBandDist:         "Distribución por Rangos Salariales:",
	ArchetypeTitle:         "Por Arquetipo",
	WorkModeTitle:          "Por Modalidad",
	LocationTitle:          "Por Ubicación",
	PayTitle:               "Rango salarial (tope publicado, $)",
	ColArchetype:           "ARQUETIPO",
	ColCount:               "CANTIDAD",
	ColAvgScore:            "AJUSTE PROM",
	PayCount:               "Puntos de datos: ",
	PayAvg:                 "Prom: ",
	PayMedian:              "Mediana: ",
	PayMax:                 "Máx: ",
	PaySourceSplit:         "%d publicados, %d estimados",
	InsightVolumeFit:       "Mayor volumen en %s (%d puestos, %.0f%%) · Mayor ajuste en %s (ajuste prom. %.1f/5)",
	InsightVolumePrimary:   "Arquetipo principal: %s (%d puestos, %.0f%% del flujo evaluado)",
	InsightWorkMode:        "Distribución laboral: el %.0f%% de los puestos opera como %s",
	InsightPayBenchmark:    "Referencia salarial: La mediana de salario máximo es $%.0fK (pico $%.0fK) en %d puntos de datos",

	// Seniority levels
	SeniorityExecutive:      "Ejecutivo",
	SeniorityStaffPrincipal: "Staff / Principal",
	SeniorityLeadManager:    "Líder / Manager",
	SenioritySenior:         "Senior",
	SeniorityMidLevel:       "Nivel Medio",
	SeniorityJuniorEntry:    "Junior / Inicial",

	// Relative dates
	TimeToday:     "hoy",
	TimeYesterday: "ayer",
	TimeDaysAgo:   "hace %dd",

	// Status display names
	StatusEvaluated:   "Evaluada",
	StatusSpeculative: "Especulativa",
	StatusApplied:     "Aplicada",
	StatusResponded:   "Respondida",
	StatusAssessment:  "Prueba",
	StatusInterview:   "Entrevista",
	StatusOffer:       "Oferta",
	StatusRejected:    "Rechazada",
	StatusDiscarded:   "Descartada",
	StatusSkip:        "OMITIR",
	StatusHired:       "Contratada",
	StatusOther:       "Otras",

	// Additional UI strings
	NoData:        "Sin datos",
	EmptyFile:     "(archivo vacío)",
	RateResponse:  "Tasa de respuesta: ",
	RateInterview: "Tasa de entrevistas: ",
	RateOffer:     "Tasa de ofertas: ",

	// Footer descriptions & hints
	HelpNav:        " navegar  ",
	HelpTabs:       " pestañas  ",
	HelpSearch:     " buscar  ",
	HelpSort:       " ordenar  ",
	HelpRefresh:    " actualizar  ",
	HelpReport:     " informe  ",
	HelpOpenURL:    " abrir URL  ",
	HelpQueue:      " encolar  ",
	HelpSkip:       " omitir  ",
	HelpUndoSkip:   " deshacer omisión  ",
	HelpRankRow:    " rango  ",
	HelpRankAll:    " rango a todas  ",
	HelpOpenPDF:    " abrir PDF  ",
	HelpCopyPDF:    " copiar ruta del PDF  ",
	HelpRegenPDF:   " regenerar PDF  ",
	HelpChange:     " cambiar  ",
	HelpColumns:    " columnas  ",
	HelpView:       " vista  ",
	HelpProgress:   " progreso  ",
	HelpStats:      " estadísticas  ",
	HelpQuit:       " salir",
	HelpKeys:       " teclas  ",
	HelpScroll:     " desplazar  ",
	HelpPage:       " página  ",
	HelpTopEnd:     " inicio/fin  ",
	HelpLanguage:   " idioma  ",
	HelpManifesto:  " manifiesto  ",
	HelpBack:       " atrás",
	HelpNavigate:   " navegar  ",
	HelpToggle:     " alternar  ",
	HelpClose:      " cerrar",
	HelpConfirm:    " confirmar  ",
	HelpCancel:     " cancelar",
	HelpFilterLive: " filtrar en vivo  ",
	HelpKeep:       " guardar  ",
	HelpClear:      " limpiar  ",

	// Picker overlay titles & bar hints
	PickerChangeStatus: "Cambiar estado:",
	PickerColumnsTitle: "─── Columnas (SPACE alternar · ESC cerrar) ───",
	SearchHintInput:    "   Enter: guardar   Esc: cancelar   Ctrl+U: limpiar",
	SearchHintNormal:   "   Esc: limpiar   /: editar",
	SearchMatching:     "  %d/%d coincidencias",
	SortLabel:          "[Orden: %s]",
	ViewLabel:          "[Vista: %s]",
	ShownCount:         "%d mostradas",
	ColReport:          "INF",
	ColPDF:             "PDF",

	// Sort & view modes
	SortScore:    "puntuación",
	SortDate:     "fecha",
	SortCompany:  "empresa",
	SortStatus:   "estado",
	SortLocation: "ubicación",
	SortPay:      "salario",
	SortLast:     "último",
	SortPosted:   "publicado",
	ViewGrouped:  "agrupado",
	ViewFlat:     "plano",

	// Inbox tab
	TabInbox:               "BANDEJA",
	ColRank:                "RANGO",
	SortRank:               "rango",
	LabelRank:              "Rango: ",
	LabelURL:               "URL: ",
	InboxEmpty:             "No hay filas pendientes en data/pipeline.md",
	InboxNotRanked:         "sin rango",
	InboxSummary:           "%d pendientes · %d sin rango",
	InboxNoWebURL:          "No es una dirección web; no se abrió nada: %s",
	InboxUnavailable:       "Bandeja no disponible; se muestran las filas anteriores: %s",
	InboxStatusQueued:      "En cola",
	InboxStatusRunning:     "En curso",
	InboxStatusPaused:      "En pausa",
	InboxStatusNeedsAnswer: "Falta respuesta",
	InboxStatusFailed:      "Fallida",
	InboxStatusDone:        "Hecha",

	InboxQueueing:         "Encolando %s ...",
	InboxQueued:           "En cola. Ejecuta batch/batch-runner.sh para evaluarla: %s",
	InboxQueueFailed:      "No se pudo encolar la fila: %s",
	InboxQueueAlready:     "Ya está en los archivos de batch; no se encoló nada: %s",
	InboxQueueRetryFailed: "Falló en el batch; reinténtalo con batch/batch-runner.sh --retry-failed: %s",
	InboxQueueUnreadable:  "No se encoló: en data/pipeline.md la URL debe ir justo después de \"- [ ] \": %s",
	InboxQueueNoWebURL:    "No es una dirección web; no se encoló nada: %s",

	InboxSkipping:       "Omitiendo %s ...",
	InboxSkipped:        "Omitida; u la devuelve: %s",
	InboxSkipWarned:     "Omitida; u la devuelve: %s — aviso: %s",
	InboxSkipUnchanged:  "Ya estaba omitida en data/pipeline.md; no cambió nada: %s",
	InboxSkipUnreadable: "No se omitió: en data/pipeline.md la URL debe ir justo después de \"- [ ] \": %s",
	InboxSkipFailed:     "No se pudo omitir la fila: %s",
	InboxSkipNoWebURL:   "No es una dirección web; no se omitió nada: %s",
	InboxUndoNothing:    "Nada que deshacer: no se omitió ninguna fila en esta sesión",
	InboxUndoing:        "Devolviendo %s ...",
	InboxUndone:         "De vuelta en la bandeja: %s",
	InboxUndoWarned:     "De vuelta en la bandeja: %s — aviso: %s",
	InboxUndoUnchanged:  "Ya no está omitida; nada que deshacer: %s",
	InboxUndoGone:       "No se devolvió: la fila ya no está en la sección Pending de data/pipeline.md: %s",
	InboxUndoFailed:     "No se pudo deshacer la omisión; u lo intenta de nuevo: %s",

	InboxRankAskRow:     "¿Dar rango a esta fila con tu CLI de agente? Usa tokens. y: sí, otra: no",
	InboxRankAskAll:     "¿Dar rango a %d fila(s) con tu CLI de agente? Usa tokens. y: sí, otra: no",
	InboxRankAskSome:    "¿Dar rango a las %d filas siguientes con tu CLI? Usa tokens. y: sí, otra: no",
	InboxRankCancelled:  "Cancelado, ninguna fila recibió rango",
	InboxRanking:        "Asignando rango a %d fila(s) con tu CLI de agente ...",
	InboxRankRunning:    "asignando rango a %d ...",
	InboxRankBusy:       "Ya hay una asignación de rango en curso; espera a que termine",
	InboxRankAlready:    "Ya tiene rango, nada que hacer: %s",
	InboxRankNone:       "Todas las filas tienen rango, nada que hacer",
	InboxRankFailed:     "No se pudo asignar rango: %s",
	InboxRankNotPending: "Sin rango: la URL debe ir justo después de \"- [ ] \" en data/pipeline.md y sin rango previo: %s",
	InboxRankedRow:      "Rango %.1f/5: %s",
	InboxRankNoScore:    "No llegó ninguna puntuación; a lo intenta de nuevo: %s",
	InboxRankedAll:      "Asignación de rango terminada; %d fila(s) siguen sin rango",
	InboxRankReadFailed: "Asignación de rango terminada, pero no se pudo leer el Inbox: %s",

	// Flash messages, labels and overlays
	FlashPDFRegenFailed:     "Falló la regeneración del PDF: ",
	FlashPDFRegenerated:     "PDF regenerado y abierto: ",
	FlashOpenFailed:         "No se pudo abrir %s: %s",
	FlashCopyPDFFailed:      "No se pudo copiar la ruta del PDF del CV al portapapeles: ",
	FlashCopiedPDF:          "Ruta del PDF del CV copiada al portapapeles: ",
	FlashStatusFailed:       "No se pudo actualizar el estado: ",
	FlashStaleBoth:          "Progreso y Estadísticas usan datos anteriores: ",
	FlashStaleHistory:       "Historial de estados no disponible; el progreso usa datos anteriores: ",
	FlashStaleProfile:       "Perfil no disponible; las Estadísticas usan datos anteriores: ",
	FlashTrackerUnavailable: "Tracker no disponible; mostrando las candidaturas anteriores: ",
	FlashNoURL:              "No se encontró URL para esta candidatura",
	FlashNoPDF:              "No se encontró PDF del CV para esta candidatura — genera uno con /career-ops pdf",
	FlashPDFPathFailed:      "No se pudo resolver la ruta del PDF del CV: ",
	FlashNoSourceHTML:       "No se encontró HTML fuente para esta candidatura — ejecuta /career-ops pdf primero",
	FlashSourceHTMLMissing:  "Falta el HTML fuente: ",
	FlashRegenerating:       "Regenerando el PDF con generate-pdf.mjs — tarda unos segundos...",
	FlashStatFailed:         "No se pudo registrar la estadística anónima: ",
	LabelArchetype:          "Arquetipo: ",
	LabelComp:               "Salario: ",
	HiredCongrats:           "🎉 ¡ENHORABUENA! 🎉",
	HiredTitle:              "¡Conseguiste el trabajo!",
	HiredSubtitle:           "Este momento es completamente tuyo. ¡Celebra la victoria!",
	HiredContinue:           "Pulsa [ Enter ] para continuar...",
	HiredShareTitle:         "¿Compartes tu historia? 🚀",
	HiredShareBody1:         "¡Nos encantaría conocer tu historia en GitHub!",
	HiredShareBody2:         "Tu historia ayuda a otros en la comunidad a ver lo que es posible.",
	HiredShareKeys:          "Pulsa [ Y ] para abrir la plantilla en el navegador / [ N ] para omitir",
	HiredStatTitle:          "¿Estadística anónima opcional? 📊",
	HiredStatBody:           "Ayúdanos a contar las contrataciones de la comunidad en el README público:",
	HiredStatRole:           "- Puesto: %s",
	HiredStatWeeks:          "- Semanas hasta la contratación: %d",
	HiredStatPrivacy:        "No se comparten nombres, empresas ni salarios.",
	HiredStatKeys:           "Pulsa [ Y ] para participar / [ N ] para mantenerlo todo local",
	PickerOpenPDF:           "Abrir PDF del CV:",
	DiscardReasonInput:      "─── Motivo (escribe + Enter) ───────────────",
	DiscardReasonInputHint:  "Enter: confirmar   Esc: volver",
	DiscardReasonHeading:    "─── Motivo de descarte (↑↓ navegar · Enter confirmar · Esc omitir) ─",
	DiscardPredicted:        "  ★ Predicho por el agente:",
	DiscardOther:            "  ── Otras opciones:",
	HelpCoverLetter:         " carta de presentación",
}

// Current points to the active language catalog. Defaults to English (&En).
var Current = &En

// languages is the single source of truth for which languages exist, in the
// order ToggleLang cycles them. SetLang, GetLang and ToggleLang all read it, so
// adding a language is one entry here rather than three separate edits that can
// drift — which is how ToggleLang came to be unable to reach Spanish.
//
// Order matters twice: it is the cycle order, and SetLang matches by prefix in
// this order. "en" before "es" is harmless since neither is a prefix of the
// other, but a future code that is a prefix of another must come after it.
var languages = []struct {
	code    string
	catalog *Catalog
}{
	{"en", &En},
	{"tr", &Tr},
	{"es", &Es},
	{"nb", &Nb},
}

// SetLang sets the active catalog based on language code prefix
// (e.g., "tr", "tr_TR" -> &Tr; "es", "es_ES" -> &Es; anything else -> &En).
func SetLang(lang string) {
	l := strings.ToLower(strings.TrimSpace(lang))
	for _, entry := range languages {
		if strings.HasPrefix(l, entry.code) {
			Current = entry.catalog
			return
		}
	}
	Current = &En
}

// ToggleLang advances Current to the next language in `languages`, wrapping.
//
// It used to flip between &En and &Tr, with every other catalog falling into
// the else branch and landing on English. Spanish was added after that was
// written, so a user who started the dashboard in Spanish pressed the key the
// help bar advertises as "lang" and could not get back — the toggle could only
// ever reach English and Turkish. Cycling makes every supported language
// reachable from every other one.
func ToggleLang() {
	for i, entry := range languages {
		if Current == entry.catalog {
			Current = languages[(i+1)%len(languages)].catalog
			return
		}
	}
	// Current points at a catalog outside the list: land somewhere defined
	// rather than leaving it unchanged, so the key always does something.
	Current = &En
}

// GetLang returns the active language code, or "en" when Current points at a
// catalog that is not in `languages`.
func GetLang() string {
	for _, entry := range languages {
		if Current == entry.catalog {
			return entry.code
		}
	}
	return "en"
}
