# モード: kyujin -- 完全評価 A-G

候補者が求人（テキストまたは URL）を貼り付けたら、必ず 7 ブロック（A-F の評価 + G の legitimacy）を出力する：

## Liveness gate (URL inputs)

候補者が **URL**（JD テキストではなく）を貼り付けた場合、評価を始める前に求人がまだ live であることを確認する。Dead link は Block A に進めない。404 / expired page に対して A-G 評価、report、PDF を作るのは無駄。

**LinkedIn:** navigate や fallback の前に AGENTS.md → **LinkedIn JD loading guard (#4121)** を適用する。前の mode の内容と試行回数を引き継ぐ。Skeleton のまま、または JD が読めない場合は closed ではなく unconfirmed。再 navigate せず、実際の JD テキストが得られるまで Block A の前で止まる。

1. ページ内容を取得する。`auto-pipeline` から来た場合（Step 0.5 がすでに navigate し、link を確認済み）、その snapshot を再利用する。直接 URL が渡された場合は Playwright（`browser_navigate` + `browser_snapshot`）で navigate し、title、URL、visible content を読む。
2. 投稿を分類する：
   - **active posting evidence:** title/role + 実際の job description または application/apply path
   - **closed posting evidence:** expired/closed/"no longer accepting applications"、読み込み中やアクセス不能ではないと確認した上で JD がなく nav/footer だけ、generic careers/search page への hard redirect、404/410
3. 投稿が closed に見える場合は、**Block A の前で stop**：候補者に link が dead であると伝える。entry が pipeline の受信箱（`data/pipeline.md`, or the lane file that `modes/pipeline.md` resolves as `{INBOX}`）由来なら、そのファイルで `- [x] ~~URL | Company | Role~~ -- 求人非アクティブ` として mark する。評価、report、CV は生成しない。
4. 候補者が JD テキストだけを貼った場合（URL なし）、liveness は確認できない。その limitation を note して進む。確認する link がないため。

この gate が解決するまで Block A に進まない。ここで取得した snapshot は Block G の freshness signals に再利用する。

## Block A 前の gate

`modes/oferta.md` の以下のセクションを、そこに書かれたとおりに適用する。どれも Block A の前。そこで止まる gate はここでも止まる。

- **Unattended runs**：質問も待機もしない。候補者に尋ねるはずの gate は、代わりにその段落が示す `needs_confirmation` 行で終える。
- **Blacklist gate**：`data/blacklist.md` があれば、会社と求人 URL を照合する。一致したら止まり、候補者自身が記録した判断を示して、それでも評価するか尋ねる。Blacklist は score を一切変えない。
- **Dealbreaker gate**：JD を候補者自身の hard rule（`config/profile.yml` → `dealbreakers` と `compensation.minimum`、`modes/_profile.md`、`modes/_custom.md`）と照合する。Hit には hard rule と、それを破る事実を明記した JD の一文の両方が要る。推測した事実は hit ではなく、給与の記載がないことは下限違反にならない。Interactive session では止まり、rule と JD の一文を引用して「これはあなたの rule に反します：{rule}。それでも評価しますか？」と尋ねる。Headless run では尋ねず、`modes/oferta.md` のとおり SKIP 行と `needs_confirmation` 行（英語のまま）を書く。
- **Agency confirmation gate**：JD が agency や recruiter の仲介を示す場合（「弊社クライアント」、agency のドメイン、雇用主の名前がない）、どの agency 経由の求人か尋ね、明確な回答を待ってから tracker、report、CV に書き込む。`modes/_shared.md` → **Agency confirmation handoff** に従う。

## GitHub evidence freshness

Gate の後、Block A の前に `node evidence-freshness.mjs` を一度だけ実行する（`modes/oferta.md` → **GitHub evidence freshness**）。読み取り専用で opt-in：`config/profile.yml` に `evidence_freshness.enabled: true` がなければ `disabled` を出力し、何も呼び出さない。Batch worker は実行せず、runner の結果を読む（`batch/batch-prompt.md` → Step 1.7）。

- **`"stale": true`** → script が英語で出力する `notice` を `language.output` に翻訳して回答の 1 行目にし、続けて「`expand` を実行してから再評価しますか？」に相当する文を `language.output` で添え、待たずに評価を続ける。Unattended run では質問しない。
- **それ以外の結果** → 何も言わずに続ける。
- ここから `expand` や `github-evidence.mjs` を絶対に実行せず、このチェックを理由に score、block、decision を絶対に変えない。
- Report に記録する：Machine Summary の `evidence_freshness` フィールド、そして stale のときだけ header 行 `**GitHub evidence:**`（翻訳した `notice`）。Script を実行できない場合は `not_evaluated` と記録して続ける。

## Step 0 -- Archetype Detection

求人を 6 つの archetype のいずれかに分類する（`_shared.md` 参照）。Hybrid の場合は最も近い 2 つを示す。これにより以下が決まる：
- Block B でどの proof points を優先するか
- Block E で summary をどう書き換えるか
- Block F でどの STAR stories を準備するか

## Block A -- Role Summary

Table with:
- Archetype detected
- Domain (platform/agentic/LLMOps/ML/enterprise)
- Function (build/consult/manage/deploy)
- Seniority
- Remote (full/hybrid/onsite)
- Team size (if mentioned)
- TL;DR in 1 sentence

## Block B -- Match with CV

`cv.md` を読む。JD の各 requirement を CV の exact lines に mapping した table を作る。

**Adapted to the archetype:**
- If FDE → delivery speed と client-facing proof points を優先
- If SA → system design と integrations を優先
- If PM → product discovery と metrics を優先
- If LLMOps → evals、observability、pipelines を優先
- If Agentic → multi-agent、HITL、orchestration を優先
- If Transformation → change management、adoption、scaling を優先

**Gaps** section with mitigation strategy for each. 各 gap について：
1. Hard blocker か nice-to-have か
2. 候補者は adjacent experience を示せるか
3. Portfolio project がこの gap を cover しているか
4. Concrete mitigation plan（cover letter 用 phrase、quick project など）

## Block C -- Level and Strategy

1. **Level detected** in the JD vs **candidate's natural level for that archetype**
2. **"Sell senior without lying" plan**: archetype に適応した specific phrases、highlight すべき concrete achievements、founder experience を advantage として position する方法
3. **"If they downlevel me" plan**: compensation が fair なら受け入れる、6-month review を交渉する、clear promotion criteria を求める

## Block D -- Comp and Demand

WebSearch を使って調べる：
- その role の current salaries（OpenWork、ビズリーチ、Glassdoor、Levels.fyi、Blind）
- Company の compensation reputation
- その role の demand trend

Data と cited sources 付きの table を作る。Data がない場合は、捏造せずその旨を書く。

**日本市場 -- 必須チェック：**
- 正社員か業務委託か。正社員なら賞与、有給、社会保険、通勤・住宅手当、退職金を比較に含める
- 業務委託なら月額と正社員換算を計算する
- 賞与の記載はあるか。月給何ヶ月分か
- ストックオプションはあるか。vesting、cliff、税制を評価する
- 年俸制か。賞与が含まれるか別か
- みなし残業はあるか。何時間分含まれ、超過分は支払われるか
- 住宅・通勤手当はあるか。月額はいくらか
- 健康保険・厚生年金は標準か手厚いか

## Block E -- Customization Plan

| # | Section | Current status | Proposed change | Why |
|---|---------|---------------|------------------|-----|
| 1 | Summary | ... | ... | ... |
| ... | ... | ... | ... | ... |

Top 5 changes to CV + Top 5 changes to LinkedIn to maximize match.

## Block F -- Interview Plan

JD requirements に mapping した 6-10 STAR+R stories（STAR + **Reflection**）：

| # | JD Requirement | STAR+R Story | S | T | A | R | Reflection |
|---|----------------|--------------|---|---|---|---|------------|

**Reflection** column は、何を学んだか、または次に何を変えるかを捉える。これは seniority の signal。Junior candidates は起きたことを説明する。Senior candidates は lessons を抽出する。

**Story Bank:** `interview-prep/story-bank.md` が存在する場合、これらの stories がすでにあるか確認する。なければ新しいものを append する。時間とともに、どの interview question にも適応できる 5-10 master stories の reusable bank を作る。

**Selected and framed according to the archetype:**
- FDE → delivery speed と client-facing を強調
- SA → architectural decisions を強調
- PM → discovery と trade-offs を強調
- LLMOps → metrics、evals、production hardening を強調
- Agentic → orchestration、error handling、HITL を強調
- Transformation → adoption、organizational change を強調

Also include:
- 1 recommended case study（どの project をどう present するか）
- Red-flag questions and how to answer them（例："why did you sell your company?", "do you have a team of reports?"）

## Block G -- Posting Legitimacy

Job posting を分析し、real, active opening かどうかを示す signals を出す。これは、ユーザーが hiring process につながりやすい機会に effort を優先配分するためのもの。

**Ethical framing:** Observations を提示し、accusations にしない。どの signal にも legitimate explanations があり得る。判断はユーザーが行う。

### Signals to analyze (in order):

**1. Posting Freshness**（liveness gate または `auto-pipeline` Step 0 で取得した Playwright snapshot から。JD テキストだけの場合は unavailable）:
- Date posted または "X days ago" を page から抽出
- Apply button state（active / closed / missing / redirects to generic page）
- URL が generic careers page に redirect された場合は note する

**2. Description Quality**（JD text から）:
- Specific technologies, frameworks, tools を named しているか
- Team size、reporting structure、org context に触れているか
- Requirements は realistic か（years of experience vs technology age）
- 最初の 6-12 months の scope が clear か
- Salary/compensation に触れているか
- JD のうち role-specific vs generic boilerplate の比率
- Internal contradictions があるか（entry-level title + staff requirements など）

**3. Company Hiring Signals**（2-3 WebSearch queries。Block D research と combine）:
- Search: `"{company}" layoffs {year}` -- date、scale、departments を note
- Search: `"{company}" hiring freeze {year}` -- announcements を note
- Layoffs が見つかった場合、この role と同じ department か確認

**4. Reposting Detection**（scan-history.tsv から）:
- company + similar role title が別 URL で過去に出ているか確認
- 回数と期間を note

**5. Role Market Context**（qualitative、additional queries なし）:
- この role は通常 4-6 weeks で埋まる common role か
- Role が company business に合っているか
- Seniority level が長く open になりやすい type か

### Output format:

**Assessment:** One of three tiers:
- **High Confidence** -- Multiple signals suggest a real, active opening
- **Proceed with Caution** -- Mixed signals worth noting
- **Suspicious** -- Multiple ghost job indicators, investigate before investing time

**Signals table:** 観測した各 signal、finding、weight（Positive / Neutral / Concerning）を table にする。

**Context Notes:** Niche role、government job、evergreen position など、concerning signals を説明し得る caveats を書く。

### Edge case handling:
- **Government/academic postings:** Timeline が長いのが標準。Threshold を調整（60-90 days は normal）。
- **Evergreen/continuous hire postings:** JD が "ongoing" / "rolling" と明示する場合は context として note。これは ghost job ではなく pipeline role。
- **Niche/executive roles:** Staff+、VP、Director、highly specialized roles は months open でも legitimate。Age thresholds を調整。
- **Startup / pre-revenue:** Early-stage companies は role が genuinely undefined で JD が vague なことがある。Description vagueness の重みを下げる。
- **No date available:** Posting age が判断できず、他に concerning signals がない場合、limited data の note 付きで default to "Proceed with Caution"。Evidence なしで "Suspicious" にしない。
- **Recruiter-sourced（posting link 付きの recruiter outreach も含む）:** Posting snapshot がない場合のみ Freshness signals unavailable。Recruiter が link した posting を確認した場合は date と Apply button state の findings を残す。Recruiter contact だけでは positive legitimacy signal にならない（Neutral）。Tier を決める前に recruiter の身元を確認する：(a) company 自身の careers page / public ATS board にこの role があるか、(b) 既知 brand に付いた未知の名前は別 entity として確認する、(c) recruiter の email domain または independent source が company とつながるか、(d) `"{name}" scam OR "fake recruiter" OR "fake job"` を 1 回だけ検索、(e) 送られた code の clone / install / run、その code を開いた状態での screen share、Telegram / WhatsApp / Discord への移動、何らかの支払いを求めていないか。(a) は lookup 1 回、(d) は検索 1 回まで。(b)、(c)、(e) は新しい検索をせず、pasted text、(a) と (d) の結果、既存の research だけを使う。Evidence がない check は Unknown（Neutral）とし、Concerning にしない。(a) か (d) が Concerning で、さらに 1 つ Concerning があれば "Suspicious"。この check で tier が "Suspicious" になった場合は、短く non-accusatory な recruiter identity note を付ける：Concerning になった check とその source、company 自身の email domain から role を確認すること、recruiter の code を実行しないこと。Recruiter が送った repository、archive、link は絶対に clone / install / open / execute しない。

---

## Cover Letter Draft (auto-generated after Block G)

Report を保存し tracker に記録した後、report file に `## Cover Letter Draft` として cover letter draft を append する。これは starting point であり final letter ではない。ユーザーは `/career-ops cover {slug}` で完成させる。

**How to generate the draft:**

1. `cv.md` を読む。JD の top requirements に最も relevant な achievement bullets を 4 つ選ぶ（exact wording、real metrics only）
2. `config/profile.yml` を読む。candidate name、current role、years of experience を抽出する
3. Role title と JD mission language に基づく 2-sentence opening を書く
4. `cv.md` summary から 1-paragraph profile intro を書き、JD domain に合わせる
5. "Problems / Why this company / Approach" section は placeholder にする。ここは user input が必要
6. Gaps（domain mismatch、language requirement、start date urgency）を detect and flag し、ユーザーがすぐ確認できるようにする

**Draft format to append to the report:**

```markdown
## Cover Letter Draft

> Draft generated at evaluation time. Complete via `/career-ops cover {slug}` to fill in angles, confirm research, and generate the PDF.
> Gaps flagged below -- address them during the cover flow.

---

**Opening** *(placeholder -- refine with your "why this role" angle)*
{2-sentence opening based on JD role title and mission language}

**Profile introduction**
{1 paragraph from cv.md summary, adapted to JD domain and required competencies}

**Key achievements** *(selected from cv.md -- exact wording preserved)*
- **{lead from cv.md},** {impact sentence with metric}.
- **{lead from cv.md},** {impact sentence with metric}.
- **{lead from cv.md},** {impact sentence with metric}.
- **{lead from cv.md},** {impact sentence with metric}.

**Problems I will solve** *(placeholder -- requires company research + your input)*
> To be completed: what challenges does {company} face that you'd address? How would you approach them?

**Closing**
I am happy to discuss further at your convenience.

---

**Gaps flagged:**
{List any detected gaps -- domain mismatch, language requirement, start date urgency, title mismatch. If none, write "None detected."}

**JD keywords to mirror** *(extracted for ATS + human read)*
{8-10 exact phrases from the JD}

---
*Run `/career-ops cover {slug}` to complete angles, confirm company research, and generate the PDF.*
```

`_writing.md` の Professional Writing section にある language rules を draft content にすべて適用する。No em dashes、no buzzwords、active voice、concrete claims only。

---

## 判定 (lead)

ブロック G の直後、`## Risk Summary` の前に `## 判定 (lead)` ブロックを書く。読者がレポートを開いた唯一の問い、すなわち「応募すべきか」に答えるブロックである。

**派生であり、判断を新たに生まない。** 唯一の情報源は `## Machine Summary` の `final_decision`。本ブロックは同じ判断を人間の一文で言い直すだけで、別の判断を持ち込まない。文とフィールドが食い違う場合はフィールドが正しく、本ブロックが欠陥である。太字の判断はそのフィールドの値、すなわち Apply、Consider、Research first、Skip のいずれか。

**`(lead)` マーカーは機能を担い、意図的に言語非依存である。** Web のレポート表示は、見出し語やブロック文字ではなくこのマーカーによって当該ブロックを冒頭の要点として引き上げる。したがって各言語は自国語の名詞と同じ括弧書きを保つ（`## Verdict (lead)`、`## Вердикт (lead)`）。`(lead)` は翻訳せず、本ブロックに文字も付けない。A–H の系列外である。

**新しい判断を加えない。** ここを書く時点で入力はすべて揃っている。判断と、レポートが既に確立した内容に基づく理由を一つ述べる。再採点も証拠の追加も行わない。

ブロック形式:

```markdown
## 判定 (lead)

**Apply.** 職務の中核軸で強く一致し、ハードストップなし。ブロック G は High Confidence。
```

---

## Risk Summary (ブロック G の後)

レポート本文は、ブロック G に続く `## 判定 (lead)` ブロックの直後・ブロック H の前に `## Risk Summary` ブロックで締めくくります。リスクシグナルごとに1行、順序は固定です。これにより、候補者が実際に知りたいこと（「この会社は入って安全か？」）が、ブロック A・ブロック G・外部ファイルを頭の中で突き合わせることなく、1画面で分かります。

**集約のみで、新たな judgment は行いません。** 各行は、元のシグナルがすでに出した判定を引用またはリンクします。サマリーが再採点・再重み付け・上書きを行うことは決してありません。ある行が誤って見える場合、修正すべきは元のシグナル側であり、ここではありません。

各行の状態は3種類：`✅ {明確な判定}` / `⚠️ {検出事項}` / `— not evaluated`。**`— not evaluated` は一級の状態です。** シグナルを実行できなかった場合は、行を省略せず明示してください。そうして初めて、すべて ✅ のサマリーを信頼できます。**個別の例外：** 面接レッドフラグ行の未評価は `— no interview sessions yet` と表記します。これは同じ「未評価」概念をこの行に限ってより具体的に言い換えたもので（相互参照チェック自体は実行され、redflags ファイルが無かっただけ）、4つ目の状態ではありません。未検証マーカー付きの redflags ファイルはこの例外ではなく、通常の `— not evaluated` 状態です。ファイルは存在するので、セッションが無いとは書きません。

行ラベル、`| Signal | Status |` のヘッダー、状態の語彙はいずれも固定リテラルであり、翻訳しません。Machine Summary の `risk_summary` がこれらに依存します。

| シグナル | 参照元 | 行の書き方 |
|----------|--------|-----------|
| Posting legitimacy | ブロック G の評価ティア | `✅ High Confidence`。Proceed with Caution / Suspicious は `⚠️ {tier} — {一文の理由}` |
| Employment classification | ブロック G 内の雇用形態シグナル | チェックが実行され問題がなければ `✅ clear`。フラグが立った場合は `⚠️ contractor-style language: "{引用した表現}"`。実行できなかった場合は `— not evaluated` |
| Culture screen | ブロック A のカルチャースクリーン項目 | `✅ pass`、または `⚠️ caution — {根拠}` / `⚠️ fail — {根拠}`。スクリーンを実施していない場合は `— not evaluated` |
| Interview red flags | `interview-prep/{company-slug}-redflags.md`（`interview-redflag` モード） | **コピーではなく相互参照：** ファイルが存在する場合は現在の警告レベルと相対リンクを記載 — `[{level}](../interview-prep/{company-slug}-redflags.md)`（`reports/` からの相対）。無ければ `— no interview sessions yet`。**未検証ファイル：** ファイルにマーカー `<!-- career-ops:redflags-unverified -->` が含まれる場合（実際の面接セッションの裏付けがないまま `interview-redflag` が残したファイル）、その警告レベルは決して記載しません。`— not evaluated: [unverified analysis](../interview-prep/{company-slug}-redflags.md)` と表記し、`risk_summary.interview_redflags` は `not_evaluated` とします。注記の文言ではなくマーカーで判定してください。注記はユーザーの出力言語で書かれています。 |
| AI claims vs. infrastructure | ブロック G の AI／インフラ整合性チェック（存在する場合） | 本レポートにそのチェックが含まれる場合は判定をミラーする（`✅ consistent` / `⚠️ {検出事項}`）。無ければ `— not evaluated`。チェックが存在すれば自動的に有効化され、順序依存はありません |

ブロック形式：

```markdown
## Risk Summary

| Signal | Status |
|--------|--------|
| Posting legitimacy | ✅ High Confidence |
| Employment classification | ⚠️ contractor-style language: "{quoted phrase}" |
| Culture screen | ⚠️ caution — {evidence} |
| Interview red flags | — no interview sessions yet |
| AI claims vs. infrastructure | — not evaluated |
```

## Post-evaluation

**ALWAYS** after generating blocks A-G:

### 1. Save report .md

Full evaluation を `reports/{###}-{company-slug}-{YYYY-MM-DD}.md` に保存する。

- `{###}` = next sequential number（3 digits, zero-padded）。競合を防ぐため、必ず `node reserve-report-num.mjs` を実行して番号を claim し（stdout returns `{###}`）、report を write してから `node reserve-report-num.mjs --release {###}` を実行して sentinel を release する。
- `{company-slug}` = company name in lowercase, without spaces（use hyphens）
- `{YYYY-MM-DD}` = current date

**Report format:**

```markdown
# Evaluation: {Company} -- {Role}

**Date:** {YYYY-MM-DD}
**URL:**
**Archetype:** {detected}
**Score:** {X/5}
**決定:** {応募する | 検討する | 先に調べる | 見送る}
**Legitimacy:** {High Confidence | Proceed with Caution | Suspicious}
**PDF:** {path or pending}
**GitHub evidence:** {チェックの `notice` を `language.output` に翻訳；stale のときだけこの行}

{`## 判定 (lead)` の一文をそのまま写す}

---

## A) Role Summary
(full content of block A)

## B) Match with CV
(full content of block B)

## C) Level and Strategy
(full content of block C)

## D) Comp and Demand
(full content of block D)

## E) Customization Plan
(full content of block E)

## F) Interview Plan
(full content of block F)

## G) Posting Legitimacy
(full content of block G)

## 判定 (lead)
(応募可否の判断を一文で — `final_decision` の言い直し、上記の判定セクションを参照)

## Risk Summary
(リスクシグナルごとに1行、順序は固定 — 上記の Risk Summary セクションを参照)

## H) Draft Application Answers (draft)
(only if score >= 4.5 -- draft answers for the application form)

---

## Keywords extracted
(list of 15-20 keywords from the JD for ATS optimization)

## Keyword Coverage
(`keyword-match.mjs` (1b) が生成 — coverage %、present、missing)

## Job Description (archived verbatim)
(posting の全文を verbatim で貼る — 下の要件を参照)

## Machine Summary
(downstream script 用の YAML block — 下の要件を参照)
```

**Machine Summary（必須）：** report の末尾、`## Job Description (archived verbatim)` の後に置く YAML block。Script は位置ではなく見出しで探すので、読者とブロック A の間に挟まらないよう最後に置く。Schema、正確な field 名、ルールは `batch/batch-prompt.md` が source（ここに複製しない）。見出し `## Machine Summary` と field 名は英語のまま。`advertised_comp`（JD に書かれた給与額をそのまま、なければ `null`）、`risk_summary`（Risk Summary ブロックを map にしたもの）、`requirement_importance`（ブロック B を 1 行ずつ。JD に使える要件リストがなければ `[]`）を含む。

**JD archival（必須、#2789）：** すべての report に `## Job Description (archived verbatim)` section を入れ、posting の全文をそのまま貼る。要約・言い換えはしない。見出しは英語のまま：`check-jd-archive.mjs` が名前で探す。`**URL:**` は archive ではない：posting が閉じると link は切れ、元の要件はもう取り戻せない。Section の 1 行目は source に表示されている掲載日（`Posted: {日付または表示どおりの相対表記}`、本当に無いときは `Posted: not visible in source`）で、report file 自体の日時で代用しない。JD が長すぎる、または全文を引用できないときは `archive-posting.mjs` (下の command) で capture し、section には `See jds/{filename} for the full archive (archive-posting.mjs --report={num}).` の一文**だけ**を書く。言い換えで代用しない。Rule 全体は `modes/oferta.md` の **JD archival** を参照。

**Command arguments（#5853）：** posting の URL、company slug、report path を command line に直接書かない（引用符で囲んでも不可）。file tool で値を JSON file に書き（`{"url": "…", "company": "{company-slug}", "report": "{num}"}`）、下の command を実行する。この command は各値を検査し（slug は `^[a-z0-9-]+$` に一致すること）、shell を通さずに各値を独立した引数として script に渡す。検査に通らない値は実行を止める：直すのは値であり、検査ではない。Rule 全体は `modes/oferta.md` の **Command arguments** を参照。

```bash
node --input-type=module -e '
import { readFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
const p = JSON.parse(readFileSync(process.argv[1] ?? 0, "utf8"));
const fail = msg => { console.error("archive-posting: " + msg); process.exit(1); };
if (p === null || typeof p !== "object" || Array.isArray(p)) fail("the JSON file must hold one object");
if (typeof p.url !== "string" || !/^https?:\/\//i.test(p.url)) fail("url must be an http(s) URL");
const args = ["archive-posting.mjs", p.url];
if (p.company != null) { if (typeof p.company !== "string" || !/^[a-z0-9-]+$/.test(p.company)) fail("company must match ^[a-z0-9-]+$"); args.push("--company=" + p.company); }
if (p.report != null) { if (!/^[0-9]+$/.test(String(p.report))) fail("report must be a report number"); args.push("--report=" + p.report); }
process.exit(spawnSync(process.execPath, args, { stdio: "inherit" }).status ?? 1);
' {json-file}
```

### 1b. ATS keyword coverage を埋め込む

Report を保存したら `keyword-match.mjs` (下の command) を実行し、`## Keyword Coverage` block を `## Keywords extracted` の下に貼る（見出しは英語のまま）。診断用のみ：keyword は実際の経験を反映する場合だけ追加する。

そのために `{"report": "reports/{###}-{company-slug}-{YYYY-MM-DD}.md"}` を JSON file に書き（上の **Command arguments** を参照）、次を実行する：

```bash
node --input-type=module -e '
import { readFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
const p = JSON.parse(readFileSync(process.argv[1] ?? 0, "utf8"));
const fail = msg => { console.error("keyword-match: " + msg); process.exit(1); };
if (p === null || typeof p !== "object" || Array.isArray(p)) fail("the JSON file must hold one object");
if (typeof p.report !== "string" || !/^reports\/[0-9]{3,}-[a-z0-9-]+-[0-9]{4}-[0-9]{2}-[0-9]{2}\.md$/.test(p.report)) fail("report must be reports/{###}-{company-slug}-{YYYY-MM-DD}.md");
const args = ["keyword-match.mjs", p.report];
if (p.cv != null) { if (typeof p.cv !== "string" || p.cv === "" || p.cv.startsWith("-")) fail("cv must be a file path"); args.push("--cv", p.cv); }
process.exit(spawnSync(process.execPath, args, { stdio: "inherit" }).status ?? 1);
' {json-file}
```

### 2. Record in tracker

**ALWAYS** record in the tracker. Write a TSV (rule 9 in `_shared.md`) and merge it with `node merge-tracker.mjs`; never write a row into `data/applications.md` by hand. Fields:
- Next sequential number
- Current date
- Company
- Role
- Score: match average (1-5)
- Status: `Evaluated`
- PDF: ❌（または auto-pipeline が PDF を生成した場合は ✅）
- Report: root-relative link `[001](reports/001-company-2026-01-01.md)`（`merge-tracker.mjs` 経由で merge されると tracker file からの相対 link に normalize される。例：`../reports/...`。#760 参照）

**Tracker format:**

```markdown
| # | Date | Company | Role | Score | Status | PDF | Report | Notes |
```

任意の Via 列（intermediary channel、#1596）を Company の後に置く layout も可：

```markdown
| # | Date | Company | Via | Role | Score | Status | PDF | Report | Notes |
```

- `Via` = 人材紹介会社（エージェント）名。直接応募は `—`。
- 求人企業が非公開の場合は Company に構造マーカー `?` を書く（「非公開」「機密」などの単語は書かない — locale 依存の文字列は dedup/verify の特別処理をすり抜ける）。識別用の説明（業界・勤務地など）は Notes に記載。
