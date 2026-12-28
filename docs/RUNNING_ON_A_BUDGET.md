# Running Career-Ops on a Budget

Token usage costs and rate limits are the most common bottlenecks when setting up a high-volume job search pipeline. Since Career-Ops processes full job descriptions, evaluates them against your CV across five weighted dimensions, and tailors resumes/cover letters, the context size can grow quickly.

Fortunately, **Career-Ops is completely AI-agnostic.** The pipeline relies on the AI coding CLI (or standalone scripts) to process prompt files under `modes/`. This means you can point your CLI to cheaper API providers or local models with **zero code changes** in Career-Ops.

---

## 1. The Core Concept: Model Agnosticism

Career-Ops is composed of local templates, Markdown prompts, and Node/Playwright scripts. The AI logic is driven entirely by whichever AI coding CLI you run it in (e.g., Claude Code, OpenCode, Qwen CLI, Codex, Antigravity CLI, or Grok Build CLI).

By choosing a CLI that supports custom model configurations and routing it to a cheaper API provider or local LLM, you can drastically reduce your pipeline running costs without losing any functionality.

---

## 2. Pick Your Spend Tier

Before diving into CLI configuration, know that career-ops has a built-in knob for controlling evaluation cost: the `spend_tier` setting in [`config/profile.yml`](../config/profile.example.yml). It controls which model tier your CLI uses to evaluate offers — no provider setup required.

| Tier | Behaviour |
|------|-----------|
| **economy** | Cheapest/fastest model, no extended thinking. Best for high-volume scanning. |
| **standard** | Balanced model, no extended thinking. Default if the key is absent. |
| **premium** | Most capable model, adaptive extended thinking. Best for high-stakes offers. |

The **economy** tier is the high-volume scanning choice — it processes the most offers per dollar. On **standard** and **premium**, a pre-screen gate automatically trims batch spend by skipping obvious mismatches before the full evaluation runs.

Set it once in your profile:

```yaml
# config/profile.yml
spend_tier: standard
```

The actual model behind each tier depends on your CLI. See the mapping table in [`modes/_shared.md`](../modes/_shared.md) for the full breakdown.

---

## 2b. Already Paying for a Subscription? Make Sure You Are Using It

If you pay for a plan (Claude Pro/Max, or the equivalent on another CLI) and you are *also* being charged per token, the usual cause is an API key sitting in your environment: **most CLIs prefer an explicit key over your logged-in subscription.** The tool cannot tell that you would rather spend the plan you already bought.

This section is Claude Code specific because that is where the question comes up most. Other CLIs have their own precedence rules: check their docs, but the shape of the problem is the same.

### Check which one you are on

```bash
echo $ANTHROPIC_API_KEY     # anything printed here is being billed per token
```

Inside Claude Code, `/status` reports the active login and shows an API-key row when a key is in use, and `/usage` shows plan usage on a subscription versus a session dollar cost on a key.

### Switch to the subscription

1. Remove the key from wherever it is exported (`~/.zshrc`, `~/.bashrc`, `~/.profile`, a project `.env`, or another tool that sets it for you). `unset ANTHROPIC_API_KEY` only affects the current shell, so edit the file too or it comes back on the next terminal.
2. Restart the terminal.
3. Run `/login` in Claude Code and sign in.

`ANTHROPIC_AUTH_TOKEN` and the cloud-provider switches (`CLAUDE_CODE_USE_BEDROCK`, `CLAUDE_CODE_USE_VERTEX`) take precedence too, so check those if a stray key is not the culprit.

### A settings.json helper can bring the key back

Even with the environment clean, `~/.claude/settings.json` can set `apiKeyHelper` — a script Claude Code runs to produce an API key on every request. When it is set, that key wins over your subscription login, so the steps above alone will not fix billing.

Check for it:

```bash
grep -n "apiKeyHelper" ~/.claude/settings.json 2>/dev/null   # any match means a helper is configured
```

Remove it then restart Claude Code:

```jsonc
{
  "apiKeyHelper": "/path/to/script.sh" // remove this line
}
```

Project-level `.claude/settings.json` and `~/.claude/settings.local.json` can set the same key — check those too if it keeps coming back.

### The batch mode is the exception worth knowing

`batch/batch-runner.sh` drives `claude -p` workers by default, and the headless path does not use the interactive login. If you want batch runs on your subscription rather than on credits, generate a long-lived token once:

```bash
claude setup-token          # requires an active Claude subscription
```

Then export the value it prints as `CLAUDE_CODE_OAUTH_TOKEN` in the environment the batch runs in. It is a credential: treat it like one, and never commit it.

### A second subscription as a fallback

If you have a second Claude subscription, set its token as `CLAUDE_CODE_OAUTH_TOKEN_FALLBACK`. Run `claude setup-token` while signed in to that account, then export the value next to the first one, in the environment the batch, the CLI scripts, or the web app starts in. It is a credential too.

When a `claude` call fails with a usage-limit message, career-ops runs that call once more on the fallback account. Later calls go straight to the fallback until the reset time in the message, or for one hour when the message names none. If the fallback account is limited too, the call fails and a batch pauses as it does today. Without the variable, nothing changes.

- It works on macOS and Linux, for `batch/batch-runner.sh`, `batch-tailor.mjs`, `rank-pipeline.mjs`, and the web app's Claude runs. A session you start yourself is not affected.
- `ANTHROPIC_API_KEY` still takes precedence over both tokens, so unset it first.
- The first 5 seconds of output are held back, so a limit message from the first account does not reach the log. Set `CAREER_OPS_CLAUDE_FALLBACK_HOLD_MS` to change that. A call that reaches its limit after that time fails as it does today.
- The reset time is kept in `~/.career-ops-claude-fallback.json`, or in the file `CAREER_OPS_CLAUDE_FALLBACK_STATE` names. The file holds no token. Delete it to go back to the first account early.

### Two things worth expecting

- **Plan limits are windows, not balances.** On a subscription you get rolling usage windows rather than a credit balance, so a heavy scan can pause you until the window resets. `spend_tier: economy` and the pre-screen gate above exist precisely to make high-volume days cheaper.
- **Details change.** Auth precedence and command names come from the CLI, not from career-ops. If something here does not match what you see, the vendor's own docs are the source of truth: [Claude Code authentication](https://code.claude.com/docs/en/authentication) and [managing costs](https://code.claude.com/docs/en/costs).

---

## 3. Configuring Alternative CLI Setups

Different CLIs offer different levels of flexibility for model routing. The two most common options for budget setups are **OpenCode** and **Qwen CLI**.

### OpenCode CLI
OpenCode is an open-source coding agent that easily routes to custom API providers (like DeepSeek, OpenRouter, Together AI) or local endpoints (Ollama).

To configure OpenCode with a custom provider:

1. Create `opencode.json` in the project root. OpenCode looks for it in the
   current directory and then walks up to the nearest git root, so the
   career-ops checkout is the right place for it. A custom endpoint goes in
   `provider.<name>.options.baseURL`, and credentials come in through `{env:VAR}`
   substitution rather than being pasted in:

   ```json
   {
     "$schema": "https://opencode.ai/config.json",
     "model": "openrouter/nvidia/nemotron-3-ultra-550b-a55b:free",
     "provider": {
       "openrouter": {
         "options": {
           "apiKey": "{env:OPENROUTER_API_KEY}"
         }
       }
     }
   }
   ```

   `openrouter` is one of OpenCode's built-in providers, so it already knows the
   base URL — you only supply the key. For a provider OpenCode does not ship,
   add `"baseURL": "https://your-endpoint/v1"` alongside `apiKey` and set
   `"npm": "@ai-sdk/openai-compatible"`, as in the verified Kimi recipe below.

2. Export only the key named in the config, then open OpenCode in the project
   directory:

   ```bash
   # Git Bash / Linux / macOS:
   export OPENROUTER_API_KEY="your_openrouter_api_key_here"

   # Windows CMD:
   set OPENROUTER_API_KEY=your_openrouter_api_key_here

   # Windows PowerShell:
   $env:OPENROUTER_API_KEY="your_openrouter_api_key_here"
   ```

   ```bash
   opencode
   ```

> **`OPENAI_API_BASE` does nothing here.** OpenCode reads neither
> `OPENAI_API_BASE` nor `OPENAI_BASE_URL`; a base URL is only ever config, as
> above. Exporting it and nothing else leaves OpenCode with no provider
> configured — which fails in a confusing way, especially in headless
> `opencode run` usage where there is no `/models` picker to fall back on.
> (`OPENAI_BASE_URL` *is* read by career-ops' own direct-API scripts —
> `openai-eval.mjs`, `openai-tailor.mjs` — see `.env.example`. That is a
> separate path from running a CLI as your engine.)

> **Headless runs need a model in config.** `opencode run` resolves its model
> from the top-level `model` key (format `provider/model`, so an OpenRouter id
> that itself contains a slash reads `openrouter/vendor/model:free`). Scripts
> that shell out to `opencode run` — `rank-pipeline.mjs`, for one — do not pass
> `--model`, so without that key there is nothing to select one.

Free model ids on OpenRouter rotate, and the one above will eventually stop
resolving. List what is currently free with:

```bash
curl -s https://openrouter.ai/api/v1/models \
  | jq -r '.data[] | select(.id|endswith(":free")) | "\(.context_length)\t\(.id)"' \
  | sort -rn
```

Prefer a large context window for career-ops: the batch paths send many rows in
a single prompt and parse strict JSON back, so a small context or a chatty small
model both fail the parse.
### Kimi K2.5 via OpenCode (Verified)

> **Kimi the model, not Kimi the CLI.** This recipe runs the Kimi K2.5 *model* through the **OpenCode** CLI. That is a different thing from using the standalone **Kimi CLI** as your host (see [Supported CLIs](SUPPORTED_CLIS.md)). The names collide; the setups don't. Follow the steps below inside OpenCode.

The following configuration was verified with Career-Ops using OpenCode and Moonshot AI's OpenAI-compatible API.

#### opencode.json

```json
{
  "$schema": "https://opencode.ai/config.json",
  "provider": {
    "moonshot": {
      "npm": "@ai-sdk/openai-compatible",
      "name": "Moonshot Kimi",
      "options": {
        "baseURL": "https://api.moonshot.ai/v1",
        "apiKey": "{env:MOONSHOT_API_KEY}"
      },
      "models": {
        "kimi-k2.5": {
          "name": "Kimi K2.5"
        }
      }
    }
  },
  "model": "moonshot/kimi-k2.5"
}
```

#### Environment variable

Linux/macOS

```bash
export MOONSHOT_API_KEY="your_api_key"
```

Windows PowerShell

```powershell
$env:MOONSHOT_API_KEY="your_api_key"
```

Windows CMD

```cmd
set MOONSHOT_API_KEY=your_api_key
```

#### Verification

This configuration was verified locally by running a complete Career-Ops evaluation.

Observed during verification:

- Evaluation completed successfully.
- Markdown evaluation report was generated successfully.
- Applications tracker was updated successfully.
- No malformed structured output was observed during this verification run.
- PDF generation was skipped because Playwright MCP was not configured in the local environment.

#### Notes

- The measured runtime reflects the complete Career-Ops pipeline (job retrieval, prompt loading, report generation, and tracker updates), not raw model inference latency.
- Kimi K2.5 worked correctly with the Moonshot OpenAI-compatible endpoint during verification.

#### Comparison

| Option | Cost | Notes |
|---------|------|------|
| OpenRouter `:free` | Free tier | Easy setup. Subject to model availability and rate limits. |
| Kimi K2.5 | Moonshot API | Verified working with OpenCode using the Moonshot OpenAI-compatible endpoint. |
| Ollama | Local | No API cost, but requires suitable local hardware and larger recommended models for reliable evaluations. |

### Qwen CLI
Qwen CLI natively supports Qwen models but can be configured to point to any custom OpenAI-compatible API base URL:
```bash
# For Git Bash / Linux / macOS:
export QWEN_API_BASE="https://api.deepseek.com/v1"
export QWEN_API_KEY="your_deepseek_api_key_here"

# For Windows CMD:
set QWEN_API_BASE=https://api.deepseek.com/v1
set QWEN_API_KEY=your_deepseek_api_key_here

# For Windows PowerShell:
$env:QWEN_API_BASE="https://api.deepseek.com/v1"
$env:QWEN_API_KEY="your_deepseek_api_key_here"
```

---

## 4. Recommended Cost-Efficient Models

When choosing a budget-friendly model, you need strong reasoning capabilities to handle the multi-dimensional scoring and resume tailoring. Here are the recommended models that hold up well under evaluation:

| Model | Provider / Endpoint | Price per 1M Input / Output Tokens | Why use it |
|-------|---------------------|------------------------------------|------------|
| **DeepSeek V3** | DeepSeek API / OpenRouter | ~$0.14 / ~$0.28 | **Top Recommendation.** Unmatched reasoning-to-price ratio; performs close to frontier models at a fraction of the cost. |
| **DeepSeek-Coder-V2** | DeepSeek API / OpenRouter | ~$0.14 / ~$0.28 | Excellent instruction-following for structured Markdown and resume tailoring. |
| **Qwen-2.5-Coder (32B / 72B)** | OpenRouter / DeepInfra | ~$0.07 - ~$0.30 | Strong coding and structured reasoning, highly cost-effective. |
| **GLM-4-Air / GLM-4** | Zhipu AI / OpenRouter | Very Cheap | Reliable multi-turn reasoning and JSON/Markdown generation. |
| **Gemini 2.5 Flash** | Google AI Studio | Free Tier (15 RPM) | Available via the standalone script `node gemini-eval.mjs`. Excellent for zero-cost low-volume runs, but subject to rate limits. |
| **Kimi K2.5** | Moonshot AI | API pricing applies | Verified with OpenCode using the Moonshot OpenAI-compatible endpoint. Produces structured Markdown suitable for Career-Ops evaluations. See the verified OpenCode recipe below. |


**How the hosted endpoints below are listed.** An entry is documentation, not a recommendation. Listing is free, position cannot be bought, and new entries go at the end of the list. An entry needs all of these:

1. **Someone answers for it.** The company or person that runs it is named, and its public terms and privacy policy are linked.
2. **The access is explained.** A public page says where the models come from. Shared or pooled accounts and resold personal subscriptions do not qualify.
3. **The user knows where the CV goes.** The entry says that the CV and the job description leave the machine, and who receives them.
4. **No referral links or codes.** If you work for the service, say so in the PR.

The full rule is in [CONTRIBUTING.md](../CONTRIBUTING.md#hosted-model-endpoints-in-the-budget-guide).

> **Standalone evaluator (no CLI config needed):** every OpenAI-compatible provider above (DeepSeek, Qwen, GLM, Together, Groq, OpenRouter, Requesty, Cheaper Inference, API Route, Runcrate, …) works directly through `node openai-eval.mjs` — just set a base URL, model, and key:
> ```bash
> OPENAI_BASE_URL=https://openrouter.ai/api/v1 \
> OPENAI_MODEL=deepseek/deepseek-chat \
> OPENAI_API_KEY=your_key \
> node openai-eval.mjs --file ./jds/job.txt
> ```
> Requesty (`https://router.requesty.ai/v1`) is another OpenAI-compatible router that works the same way — one key across OpenAI, Anthropic, Google, DeepSeek and others. Prompt caching depends on the model: Anthropic models honor the `cache_control` breakpoints the script already sends, while OpenAI models such as `gpt-4o-mini` cache automatically on the provider side without any request changes:
> ```bash
> OPENAI_BASE_URL=https://router.requesty.ai/v1 \
> OPENAI_MODEL=openai/gpt-4o-mini \
> OPENAI_API_KEY=your_requesty_key \
> node openai-eval.mjs --file ./jds/job.txt
> ```
> Cheaper Inference (`https://api.cheaperinference.com/v1`) is an OpenAI-compatible gateway that works the same way. Model ids are bare (no vendor prefix), such as `gpt-5.4-mini`:
> ```bash
> OPENAI_BASE_URL=https://api.cheaperinference.com/v1 \
> OPENAI_MODEL=gpt-5.4-mini \
> OPENAI_API_KEY=your_cheaperinference_key \
> node openai-eval.mjs --file ./jds/job.txt
> ```
>
> API Route (`https://global.api-route.com/v1`) uses the same OpenAI-compatible configuration. Set an exact chat-completions model id available to your account (listed by its authenticated `/v1/models` endpoint); `gpt-5.5` is an example, not a new default:
> ```bash
> OPENAI_BASE_URL=https://global.api-route.com/v1 \
> OPENAI_MODEL=gpt-5.5 \
> OPENAI_API_KEY=your_api_route_key \
> node openai-eval.mjs --file ./jds/job.txt
> ```
> As with other hosted providers, this sends your CV and job description to the configured endpoint. Use it only if you choose to share that data with the provider.
>
> OpenCode Go (`https://opencode.ai/zen/go/v1`) is an OpenAI-compatible gateway that works the same way. Its docs ask clients to identify themselves and send a session id, so `openai-eval.mjs` and `openai-tailor.mjs` send a `User-Agent` (`career-ops/<version>`) and one `x-opencode-session` id per run automatically, for `opencode.ai` only. Per its [docs](https://opencode.ai/v2/docs/console/go/#where-can-i-use-it), Go is designed for coding-agent traffic and is monitored for abuse, so check its terms before pointing batch evaluations at it.
>
> Runcrate (`https://api.runcrate.ai/v1`) is another OpenAI-compatible endpoint that works the same way. Model ids carry the vendor prefix, such as `deepseek-ai/DeepSeek-V4.1-Flash`:
> ```bash
> OPENAI_BASE_URL=https://api.runcrate.ai/v1 \
> OPENAI_MODEL=deepseek-ai/DeepSeek-V4.1-Flash \
> OPENAI_API_KEY=your_runcrate_key \
> node openai-eval.mjs --file ./jds/job.txt
> ```
> As with other hosted providers, this sends your CV and job description to the configured endpoint.
>
> CloudGPU (`https://cloudgpu.app/v1`) is another OpenAI-compatible endpoint that works the same way, for example with `deepseek-v4.1-flash`:
> ```bash
> OPENAI_BASE_URL=https://cloudgpu.app/v1 \
> OPENAI_MODEL=deepseek-v4.1-flash \
> OPENAI_API_KEY=your_cloudgpu_key \
> node openai-eval.mjs --file ./jds/job.txt
> ```
> As with other hosted providers, this sends your CV and job description to the configured endpoint.
>
> cheapaimodel (`https://api.cheapaimodel.ai/v1`) is another OpenAI-compatible endpoint that works the same way, for example with `deepseek-v4-1-flash`:
> ```bash
> OPENAI_BASE_URL=https://api.cheapaimodel.ai/v1 \
> OPENAI_MODEL=deepseek-v4-1-flash \
> OPENAI_API_KEY=your_cheapaimodel_key \
> node openai-eval.mjs --file ./jds/job.txt
> ```
> As with other hosted providers, this sends your CV and job description to the configured endpoint.
>
> MartLLM (`https://api.martllm.com/v1`) is another OpenAI-compatible endpoint that works the same way, for example with `deepseek/deepseek-v4-flash`. It is prepaid pay-as-you-go, with no free tier:
> ```bash
> OPENAI_BASE_URL=https://api.martllm.com/v1 \
> OPENAI_MODEL=deepseek/deepseek-v4-flash \
> OPENAI_API_KEY=your_martllm_key \
> node openai-eval.mjs --file ./jds/job.txt
> ```
> As with other hosted providers, this sends your CV and job description to the configured endpoint. MartLLM then routes each request to one of the third-party model providers it works with, so your CV and job description also reach that provider.
>
> Standard Compute (`https://api.stdcmpt.com/v1`) is another OpenAI-compatible endpoint that works the same way. The `StandardCompute` model id sends each request to the cheapest enabled model that can handle it, with automatic fallback; pinned model ids are listed at `https://api.stdcmpt.com/v1/models`:
> ```bash
> OPENAI_BASE_URL=https://api.stdcmpt.com/v1 \
> OPENAI_MODEL=StandardCompute \
> OPENAI_API_KEY=your_standardcompute_key \
> node openai-eval.mjs --file ./jds/job.txt
> ```
> As with other hosted providers, this sends your CV and job description to the configured endpoint.
>
> onomeo (`https://onomeo.com/v1`) is another OpenAI-compatible endpoint that works the same way, for example with `deepseek-v4.1-flash`. An evaluation prompt is longer than onomeo's free models accept, so it needs a topped-up balance:
> ```bash
> OPENAI_BASE_URL=https://onomeo.com/v1 \
> OPENAI_MODEL=deepseek-v4.1-flash \
> OPENAI_API_KEY=your_onomeo_key \
> node openai-eval.mjs --file ./jds/job.txt
> ```
> As with other hosted providers, this sends your CV and job description to the configured endpoint. onomeo then forwards each request to the model's upstream provider, so your CV and job description also reach that provider.
>
> TrustedRouter (`https://api.trustedrouter.com/v1`) is another OpenAI-compatible endpoint that works the same way, for example with `deepseek/deepseek-v4-flash`. Model ids are vendor-prefixed and listed at `https://api.trustedrouter.com/v1/models`:
> ```bash
> OPENAI_BASE_URL=https://api.trustedrouter.com/v1 \
> OPENAI_MODEL=deepseek/deepseek-v4-flash \
> OPENAI_API_KEY=your_trustedrouter_key \
> node openai-eval.mjs --file ./jds/job.txt
> ```
> As with other hosted providers, this sends your CV and job description to the configured endpoint. TrustedRouter then forwards each request to the model's upstream provider, so your CV and job description also reach that provider.
>
> Straitly (`https://api.straitly.ai/v1`) is another OpenAI-compatible endpoint that works the same way, for example with `deepseek/deepseek-v4-1-flash-1017` or `claude-sonnet-5-5`. Model ids for 100+ models are listed at `https://straitly.ai/models` (and `https://api.straitly.ai/v1/models`):
> ```bash
> OPENAI_BASE_URL=https://api.straitly.ai/v1 \
> OPENAI_MODEL=deepseek/deepseek-v4-1-flash-1017 \
> OPENAI_API_KEY=your_straitly_key \
> node openai-eval.mjs --file ./jds/job.txt
> ```
> As with other hosted providers, this sends your CV and job description to the configured endpoint. Straitly then forwards each request to the model's upstream provider, so your CV and job description also reach that provider.
>
> TopxAI (`https://api.topxai.xyz/v1`) is another OpenAI-compatible endpoint, serving its own `topx-pip`, `topx-arc` and `topx-orb` models (1M-token context). Models and prices are listed at `https://api.topxai.xyz/pricing`:
> ```bash
> OPENAI_BASE_URL=https://api.topxai.xyz/v1 \
> OPENAI_MODEL=topx-pip \
> OPENAI_API_KEY=your_topxai_key \
> node openai-eval.mjs --file ./jds/job.txt
> ```
> As with other hosted providers, this sends your CV and job description to the configured endpoint. How TopxAI handles request content is described at `https://api.topxai.xyz/privacy-policy`.
>
> IteraCompute (`https://api.iteracompute.com/v1`) is another OpenAI-compatible endpoint that works the same way, for example with `deepseek/deepseek-v4.1-flash-1017` or `anthropic/claude-sonnet-5-5`. Live vendor-prefixed model ids are listed at `https://iteracompute.com/models/` (and `https://api.iteracompute.com/v1/models`):
> ```bash
> OPENAI_BASE_URL=https://api.iteracompute.com/v1 \
> OPENAI_MODEL=deepseek/deepseek-v4.1-flash-1017 \
> OPENAI_API_KEY=your_iteracompute_key \
> node openai-eval.mjs --file ./jds/job.txt
> ```
> As with other hosted providers, this sends your CV and job description to the configured endpoint. IteraCompute forwards each request to the model's upstream provider, and request-content handling is described at `https://iteracompute.com/privacy.html`.
>
> Lunomi (`https://api.lunomi.io/v1`) is another OpenAI-compatible endpoint, serving 1M-context open-weight FP8 models (`deepseek-v4.1-flash-uncensored`, `deepseek-v4.1-flash-uncensored-nothink`, `qwen4-35b-a3b-uncensored`, and `qwen4-35b-a3b-uncensored-nothink`) with automatic prefix caching. Models and prices are listed at `https://lunomi.io/pricing`:
> ```bash
> OPENAI_BASE_URL=https://api.lunomi.io/v1 \
> OPENAI_MODEL=deepseek-v4.1-flash-uncensored-nothink \
> OPENAI_API_KEY=your_lunomi_key \
> node openai-eval.mjs --file ./jds/job.txt
> ```
> As with other hosted providers, this sends your CV and job description to the configured endpoint. How Lunomi handles request content is described at `https://lunomi.io/privacy`.
>
> Atlara (`https://api.atlara.ai/v1`) is an OpenAI-compatible endpoint: one key serves open models such as DeepSeek and Qwen alongside Claude, GPT and Gemini. `GET /v1/models` with your key lists the model ids; docs are at `https://cloud.atlara.ai/docs`:
> ```bash
> OPENAI_BASE_URL=https://api.atlara.ai/v1 \
> OPENAI_MODEL=DeepSeek-V4.1-Flash \
> OPENAI_API_KEY=your_atlara_key \
> node openai-eval.mjs --file ./jds/job.txt
> ```
> As with other hosted providers, this sends your CV and job description to the configured endpoint. How Atlara handles request content is described at `https://atlara.ai/privacy`.
>
> airub (`https://api.airub.ru/v1`) is another OpenAI-compatible endpoint that works the same way, for example with `gpt-5.4-mini` or `claude-sonnet-5-5`. Model ids are listed at `https://airub.ru/models` (in Russian) and at `https://api.airub.ru/v1/models` (needs a key):
> ```bash
> OPENAI_BASE_URL=https://api.airub.ru/v1 \
> OPENAI_MODEL=gpt-5.4-mini \
> OPENAI_API_KEY=your_airub_key \
> node openai-eval.mjs --file ./jds/job.txt
> ```
> As with other hosted providers, this sends your CV and job description to the configured endpoint. Request-content handling is described at `https://airub.ru/privacy` (in Russian).
>
> AIGROW (`https://aigrow.gg/v1`) is another OpenAI-compatible endpoint: one prepaid key serves Claude, GPT, Gemini, Grok, Qwen and Kimi models, for example `claude-haiku-5.5` or `claude-sonnet-5.5`. `GET https://aigrow.gg/v1/models` lists the model ids with their prices and needs no key:
> ```bash
> OPENAI_BASE_URL=https://aigrow.gg/v1 \
> OPENAI_MODEL=claude-haiku-5.5 \
> OPENAI_API_KEY=your_aigrow_key \
> node openai-eval.mjs --file ./jds/job.txt
> ```
> As with other hosted providers, this sends your CV and job description to the configured endpoint. How AIGROW handles request content is described at `https://aigrow.gg/privacy`.
>
> bf16.ai (`https://api.bf16.ai/v1`) is another OpenAI-compatible endpoint that works the same way, serving 1M-context uncensored open-weight models (`deepseek/deepseek-v4.1-flash-uncensored`, `qwen/qwen4-35b-a3b-uncensored`, `zai-org/glm-5.3-flash-uncensored`, `zai-org/glm-5.3-uncensored`, `moonshotai/kimi-k3.1-pro-uncensored`) and router aliases (`bf16/auto`). Models and prices are listed at `https://bf16.ai/pricing` (and publicly at `https://api.bf16.ai/v1/models` with no key required):
> ```bash
> OPENAI_BASE_URL=https://api.bf16.ai/v1 \
> OPENAI_MODEL=deepseek/deepseek-v4.1-flash-uncensored \
> OPENAI_API_KEY=sk-bf16-v1-... \
> node openai-eval.mjs --file ./jds/job.txt
> ```
> As with other hosted providers, this sends your CV and job description to the configured endpoint. How bf16.ai handles request content and retention is described at `https://bf16.ai/privacy`.
>
> Hopscotch (`https://api.hopscotchlabs.ai/v1`) is another OpenAI-compatible endpoint that works the same way. Model ids are `provider/model`, for example `z-ai/glm-5.3` or `anthropic/claude-sonnet-5-5`; `GET https://api.hopscotchlabs.ai/v1/models` lists them (needs a key). Docs are at `https://docs.hopscotchlabs.ai/integrations/overview`:
> ```bash
> OPENAI_BASE_URL=https://api.hopscotchlabs.ai/v1 \
> OPENAI_MODEL=z-ai/glm-5.3 \
> OPENAI_API_KEY=your_hopscotch_key \
> node openai-eval.mjs --file ./jds/job.txt
> ```
> As with other hosted providers, this sends your CV and job description to the configured endpoint. Hopscotch forwards each request to the model's upstream provider; request-content handling is described at `https://hopscotchlabs.ai/privacy`.
>
> AtmoRouter (`https://atmorouter.dev/v1`) is another OpenAI-compatible endpoint that works the same way. Model ids carry a route prefix, for example `zai/glm-5.3`; `GET https://atmorouter.dev/v1/models` lists them and needs no key. It is prepaid and pay-as-you-go:
> ```bash
> OPENAI_BASE_URL=https://atmorouter.dev/v1 \
> OPENAI_MODEL=zai/glm-5.3 \
> OPENAI_API_KEY=your_atmorouter_key \
> node openai-eval.mjs --file ./jds/job.txt
> ```
> As with other hosted providers, this sends your CV and job description to the configured endpoint. How AtmoRouter handles request content is described at `https://atmorouter.dev/privacy`.
>
> BullModel (`https://api.bullmodel.com/v1`) is another OpenAI-compatible multi-model gateway that works the same way (`deepseek-v4.1-flash`, `gpt-5.4-mini`, `claude-sonnet-5.5`). Check `https://www.bullmodel.com/assets/model-catalog.json` (no key needed) or `GET https://api.bullmodel.com/v1/models` (with your key), and see [BullModel docs](https://www.bullmodel.com/docs):
> ```bash
> OPENAI_BASE_URL=https://api.bullmodel.com/v1 \
> OPENAI_MODEL=deepseek-v4.1-flash \
> OPENAI_API_KEY=your_bullmodel_key \
> node openai-eval.mjs --file ./jds/job.txt
> ```
> As with other hosted providers, this sends your CV and job description to the configured endpoint. BullModel routes prompts solely for inference and does not train models on your traffic (`https://www.bullmodel.com/privacy`).
>
> Fluence Inference (`https://api.fluence.cloud/v1`) is another OpenAI-compatible endpoint that works the same way. Model ids are `vendor/model`, for example `deepseek/deepseek-v4.1-flash`, `z-ai/glm-5.3` or `openai/gpt-5.4-mini`. The model list and prices are public: `GET https://api.fluence.cloud/v1/models` needs no key, and the same catalog is at `https://inference.fluence.cloud/models`. Usage is billed from prepaid credits:
> ```bash
> OPENAI_BASE_URL=https://api.fluence.cloud/v1 \
> OPENAI_MODEL=deepseek/deepseek-v4.1-flash \
> OPENAI_API_KEY=your_fluence_key \
> node openai-eval.mjs --file ./jds/job.txt
> ```
> As with other hosted providers, this sends your CV and job description to the configured endpoint. The example as written does not ask for a zero-data-retention route, so the serving provider may retain them. `GET https://api.fluence.cloud/v1/models?zdr=true` lists the models that offer zero-data-retention routes (`zdr_available`); confirm the retention terms with Fluence if that matters to you.
>
> Run `node openai-eval.mjs --help` for per-provider examples. For 100% local/private use, point `--url` at a local server (LM Studio / Rapid-MLX / llama.cpp / vLLM) or use `node ollama-eval.mjs`.

> NVIDIA NIM also works (hosted `https://integrate.api.nvidia.com/v1` or a self-hosted container's `/v1`), e.g. `--model meta/llama-3.3-70b-instruct`. The hosted free tier can queue for minutes, so raise `OPENAI_TIMEOUT_MS` above the 300s default.

> **Output cap (`CAREER_OPS_MAX_TOKENS`, default `32768`).** `openai-eval.mjs` and `openai-tailor.mjs` send this as `max_tokens` (as `max_completion_tokens` to `api.openai.com`, whose reasoning models reject `max_tokens`). Without a cap, OpenRouter reserves credit for the model's whole output window before generating anything and answers **HTTP 402** when your balance cannot cover that reservation, even when the report itself costs cents. The default holds a full A-G report (about 9K tokens) plus the reasoning a thinking model spends first. If you see a 402 on a low balance, lower it (`CAREER_OPS_MAX_TOKENS=16384`); if the script warns that the reply stopped at the cap, raise it. `openai-tailor.mjs` saves nothing in that case, since a CV cut off at the cap is missing its last sections. `openrouter-runner.mjs` (`npm run or:*`) reads the same variable, but its default stays at 8192: raise it there when a pinned reasoning model's evaluation fails as cut off at `max_tokens`.

## 5. Local LLM Tradeoffs (Ollama / Llama.cpp)

Running a model 100% locally via Ollama is completely free, but it comes with significant tradeoffs:

### The Size vs. Quality Tradeoff
- **Avoid Small Models (e.g., 8B parameters)**: Models like Llama 3 8B or Qwen-2.5-Coder 7B are generally **too weak** for Career-Ops. They frequently fail to follow the complex evaluation schemas (A-G blocks), fail to output valid Markdown/JSON structures, or generate low-quality, generic resume customizations.
- **Minimum Recommended Size**: Use at least a **32B+ or 70B+ model** (such as Qwen 2.5 Coder 32B/72B or Llama 3.1 70B) for reliable scoring and high-quality resume tailoring.

### Hardware & VRAM Requirements
Running 32B or 70B models locally requires substantial system resources:
- A **32B model** requires a GPU with at least **16GB - 24GB VRAM** (e.g., RTX 3090/4090, Mac Studio, or Apple Silicon Mac with 32GB+ unified memory).
- A **70B model** requires at least **48GB VRAM** to run at decent speeds.

> 💡 **Budget Tip**: For most users, running **DeepSeek V3** or **Qwen 2.5 Coder 72B** via a cheap hosted API (like DeepSeek directly or OpenRouter) is far more efficient and cost-effective than investing in local hardware, costing only a few cents for dozens of evaluations.

### Ollama + OpenCode Quick-Start (Verified)
For users who want a completely local setup on Apple Silicon, Ollama can be used with OpenCode without an API key.

The following setup was verified on an Apple Silicon Mac with 16 GB unified memory.

1. Install Ollama and make sure it is running.
2. Pull the model:

   ```bash
   ollama pull command-r7b
   ```
3. Verify that the model is available:
   ```bash
   ollama list
   ```
4. Launch OpenCode with the local model:

    ```bash
    ollama launch opencode --model command-r7b
    ```
5. From OpenCode, point the agent at your Career-Ops checkout and run a simple repository task to confirm that the model can interact with the repository.

- **Verified hardware:** Apple M4, 16 GB unified memory
- **Model:** `command-r7b` (7B parameters)
- **Inference:** Local through Ollama
- **API key:** Not required
- **API cost:** $0

Observed result: OpenCode launched successfully with `command-r7b`. A simple prompt completed in approximately 57 seconds. The model produced a reasonable high-level README summary, but it did not reliably read repository files through OpenCode during testing. For complex repository tasks, larger models may provide better accuracy.

> **Performance and quality note:** Smaller local models can be useful on memory-constrained hardware, but they may be less reliable than larger hosted models for complex Career-Ops evaluations, repository analysis, and resume tailoring. Use this setup when local execution and zero API cost are more important than maximum output quality.
---

## 6. Token-Saving Best Practices

To prevent unnecessary API costs or hitting rate limits, implement the following practices:

1. **Use the Batch Limit Flag**:
   Instead of manually splitting `batch/batch-input.tsv`, use the `--limit <N>` flag to process only a small capped number of offers (e.g. 5-10) in a single run. This lets you inspect the output quality before committing to a larger run:
   ```bash
   ./batch/batch-runner.sh --limit 5
   ```
2. **Use the Dry Run Flag**:
   Always run a dry run first to verify which offers will be processed:
   ```bash
   ./batch/batch-runner.sh --dry-run
   ```
3. **Resume Interrupted Runs**:
   If a batch run stops part-way, do not restart from scratch. Run the same command again: completed offers are skipped and the rest are picked up, so no tokens go to work that already finished:
   ```bash
   ./batch/batch-runner.sh
   ```
   If the run paused on a Claude session or usage limit, the offers that hit it are marked `paused_rate_limit`, and a plain run leaves them alone. Once the limit resets, re-run just those with `--resume-paused`, then run without it for the offers that had not started:
   ```bash
   ./batch/batch-runner.sh --resume-paused
   ./batch/batch-runner.sh
   ```
4. **Use `--verify` on Scans**:
   When running job board scans, use the liveness verifier to filter out expired postings before they enter your pipeline. This prevents wasting LLM tokens evaluating closed jobs:
   ```bash
   npm run scan -- --verify
   ```


### Cap interactive sessions (~10 roles)

Evaluating many roles in one interactive session degrades the output well before the quota runs out. At 40+ evaluations in a single session, reports started mixing job titles and dates, and CV PDFs came out wrong. Cap an interactive session at about ten role evaluations, then `/clear` or start a fresh session.

The real limit is tokens of accumulated job text, not a hard role count. When descriptions are long, cut the batch roughly in half.

To evaluate more than that in one go, use `batch/batch-runner.sh`. It reuses one worker instead of letting context pile up across interactive turns. Source: [discussion #1089](https://github.com/career-ops-hq/career-ops/discussions/1089).

---

## 7. Worked Example: Running the Pipeline Cheaply

Here is a concrete, end-to-end walkthrough of scanning for jobs and evaluating a single posting using **DeepSeek V3 via OpenRouter** and the standalone `openai-eval.mjs` evaluator. This bypasses the need for an expensive CLI agent for the heavy evaluation block.

### Step 1: Scan for Job Offers (0 Tokens)
The portal scanner queries ATS APIs directly using Playwright and standard HTTPS requests. It doesn't use the LLM to read job boards.
```bash
node scan.mjs
```
**Cost:** 0 tokens, $0.00.
*(This generates a list of new job URLs and populates `data/pipeline.md`.)*

### Step 2: Fetch the Job Description (0 Tokens)
Open one of the URLs found by the scanner, copy the text of the job description, and save it locally (e.g., `jds/my-target-role.txt`).

### Step 3: Evaluate the Offer (~4,500 Tokens)
We'll run the evaluation against OpenRouter's DeepSeek V3 endpoint. The script reads your `cv.md` and the job description, then generates the full A-G evaluation report and tracker entry.

```bash
OPENAI_API_KEY="sk-or-your_openrouter_key" \
node openai-eval.mjs \
  --url https://openrouter.ai/api/v1 \
  --model deepseek/deepseek-chat \
  --file ./jds/my-target-role.txt
```

**Approximate Token Usage:**
- **Input:** ~32,000 tokens. The static prefix alone is **29,341**: the script sends `modes/_shared.md` (7,307) plus `modes/oferta.md` (22,034) as the system prompt, and your `cv.md` and the JD come on top of that. Measured on 4 November 2026 with the command below.
- **Output:** ~1,000 tokens (the A-G evaluation report).
- **Cost:** at DeepSeek V3 prices (~$0.14/1M input, ~$0.28/1M output), roughly **$0.005 per evaluation**. Still cheap, and cheap enough that the number below matters more than this one.

Measure it yourself rather than trusting this paragraph, because these files grow with every release:

```bash
node --input-type=module -e "
import { estimateTokens } from './lib/context-budget.mjs';
import { readFileSync } from 'fs';
for (const f of ['modes/_shared.md','modes/oferta.md','AGENTS.md'])
  console.log(f, estimateTokens(readFileSync(f,'utf8')));"
```

### What the default path costs (this is the number most people are actually paying)

The figures above are for the standalone script. **If you paste a job URL into your CLI instead, the agent loads `AGENTS.md` (23,430) + `modes/_shared.md` (7,307) + `modes/oferta.md` (22,034) = about 53,000 tokens of instructions per evaluation** (measured on 4 November 2026 with the command above), before your CV, the job description, or any tool output. That is the real floor of an interactive evaluation, and it is why a long session of pasting URLs burns a quota that a batch of standalone script calls would not.

Two things follow from that, and they are the cheapest wins available:

- **Batch beats pasting** when you have several roles: `batch/batch-runner.sh` reuses one worker instead of re-sending the instructions per role.
- **One evaluation is not the risk; unbounded research is.** A single evaluation used to be able to fan out into dozens of subagents and burn tens of millions of tokens (issue #1235). The modes now cap web research at five queries and forbid spawning subagents for it, so an evaluation stays bounded. If you write your own mode, keep that cap: it is the difference between a $0.005 evaluation and an exhausted five-hour limit.

### Measured: one Claude Code evaluation, per model

The ~53,000 tokens above are the instruction floor of a single turn. A real evaluation takes 14–25 turns and re-reads its context on each one, so the total it processes is far larger — most of it served from the prompt cache. These are the averages of 108 recorded `/career-ops oferta` runs in headless Claude Code (golden set, one synthetic profile, web research off); method and caveats in [`evals/results/README.md`](../evals/results/README.md).

| Per evaluation | Haiku 4.5 | Sonnet 5 | Opus 5.5 | Opus 5 |
|---|---|---|---|---|
| **On a subscription (Pro/Max):** tokens processed / generated | 0.76M / 12k | 2.4M / 32k | 1.1M / 15k | 1.9M / 30k |
| Turns | 14 | 25 | 14 | 24 |
| Wall time | 2.6 min | 5.5 min | 2.3 min | 6.4 min |
| **On an API key:** cost at list price | $0.25 | $1.27 | $1.26 | $2.84 |
| Mean score difference vs Opus 5 | 0.48 | 0.28 | 0.30 | — |

A subscription spends usage-window allowance rather than dollars; how it weighs each token type is Anthropic's accounting, so read the token row as the relative signal between models, not as an exact share of your limit.

What to do with it:

- **Interactive sessions** run on whatever `/model` you picked — `spend_tier` does not switch it. If you evaluate on Opus 5, Opus 5.5 gave equivalent scores with fewer tokens and about a third of the wait.
- **Batch** workers run on the tier's model (section 2), billed to your key or to your plan through `CLAUDE_CODE_OAUTH_TOKEN` (section 2b).
- **Haiku 4.5** is the cheapest on both views but not yet a drop-in: its scores ran ~0.5 higher than Opus and moved ±0.4 between identical runs, so double-check anything it puts near 4.0.

These numbers age with every model and prompt release, and they predate the current tier models: `spend_tier` now maps to Haiku 5.5, Sonnet 5.5 and Opus 5.5 (the Spend Tier table in [`modes/_shared.md`](../modes/_shared.md)), and only Opus 5.5 is in the table above. Re-measure with `node evals/record-claude.mjs` (it spends real money; see [`evals/README.md`](../evals/README.md)).

### Step 4: Tailor the CV HTML (~3,000 Tokens)

Now, use the headless tailor to inject JD keywords, reorder experience, and build the customized HTML for the role.

```bash
OPENAI_API_KEY="sk-or-your_openrouter_key" \
node openai-tailor.mjs \
  --url https://openrouter.ai/api/v1 \
  --model deepseek/deepseek-chat \
  --jd ./jds/my-target-role.txt \
  --report reports/001-companyname-2026-07-07.md
```

**Cost:** ~3,000 tokens (less than $0.001). This outputs a customized HTML file in the `output/` directory.

### Step 5: Generate ATS-Optimized PDF (0 Tokens)

Once you have the tailored HTML file, the PDF generator uses Playwright to compile it into a tailored CV PDF.

```bash
node generate-pdf.mjs output/cv-candidate-companyname.html output/cv-candidate-companyname-2026-07-07.pdf --format=letter --report=001
```

**Cost:** 0 tokens, $0.00.

By routing the heaviest step (Evaluation) to a cheap OpenAI-compatible endpoint, a complete end-to-end job application cycle drops from ~$0.05 - $0.15 on frontier models to a fraction of a cent, allowing you to run bulk batch processing affordably.

---

## 8. Zero-Cost Paths (No Claude / Paid CLI Required)

Career-ops ships a full pipeline that runs **entirely on free models** — no Claude Code, no Anthropic API key, no paid CLI subscription. Everything below works out of the box after a one-time `.env` setup.

### Path A: OpenRouter Free Models (`or:*` scripts)

No Claude Code CLI required — uses OpenRouter free models with automatic fallback.

**npm shortcuts** (cover the whole pipeline):

```bash
npm run or:scan        # Scan portals for new listings (Greenhouse API, 0 tokens)
npm run or:pipeline    # Process all pending URLs from data/pipeline.md
npm run or:eval        # Evaluate a single offer (paste URL or text)
npm run or:apply       # Generate draft application answers for a report
```

**Usage**

```bash
node openrouter-runner.mjs scan              # Scan Greenhouse API companies for new listings
node openrouter-runner.mjs evaluate <url>    # Evaluate a job by URL
node openrouter-runner.mjs evaluate          # Paste job text interactively
node openrouter-runner.mjs pipeline          # Process all pending URLs from pipeline.md
node openrouter-runner.mjs apply <report_no> # Generate draft application form answers
node openrouter-runner.mjs models            # List available free models
node openrouter-runner.mjs help              # Show this help
```

**Setup:**

```bash
1. copy .env.example .env
2. Add OPENROUTER_API_KEY=sk-or-v1-... to .env
3. Free API key: https://openrouter.ai
```

### Path B: Fully Local with Ollama (`ollama:eval`)

If you want **zero network calls** and complete privacy, run evaluations against a local Ollama instance:

```bash
npm run ollama:eval
```

This calls `ollama-eval.mjs` which hits your local Ollama server. No API key, no internet, no cost. See [Section 5](#5-local-llm-tradeoffs-ollama--llamacpp) for model size recommendations (32B+ minimum for reliable scoring).

### Path C: Any OpenAI-Compatible Endpoint (`openai:eval`)

Point at **any** endpoint that speaks the OpenAI chat-completions API — NVIDIA NIM (free tier), Zhipu GLM, Together, Groq, LM Studio, llama.cpp, vLLM, or even Ollama's `/v1` route:

```bash
npm run openai:eval
```

Configure via `.env`:

```dotenv
OPENAI_BASE_URL=https://integrate.api.nvidia.com/v1   # or any compatible base URL
OPENAI_MODEL=meta/llama-3.1-70b-instruct              # model name at that endpoint
OPENAI_API_KEY=your_provider_key_here                  # some free endpoints need a key
```

Run `node openai-eval.mjs --help` for per-provider examples with exact URLs and model names.

**Which to pick:** Start with **Path A** (one env var, full pipeline). Use B for air-gapped/local-only, C if you already run your own inference endpoint.
