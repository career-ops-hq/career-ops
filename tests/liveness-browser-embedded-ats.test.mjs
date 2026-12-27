// tests/liveness-browser-embedded-ats.test.mjs — checkUrlLiveness reads the
// Apply control where a careers page actually puts it: in an embedded ATS
// frame on another origin, inside nested shadow roots, and on a page whose
// posting id was reissued by a redirect.
//
// Measured 2026-12-04, four live postings read uncertain/no_apply_control:
//   - A careers page reached by ?ashby_jid=, and one at
//     /job-detail/{greenhouse id}/, embed their ATS in a cross-origin frame (jobs.ashbyhq.com,
//     job-boards.greenhouse.io) whose address names the posting. Only
//     same-origin frames were read, so the Apply control inside was missed.
//   - A Salesforce Experience Cloud careers page renders "Apply for this
//     Position" as a <button> eight shadow roots deep, which
//     document.querySelectorAll does not reach.
//
// This file launches Chromium and is skipped with a warning where it cannot
// launch (a failure under `test-all.mjs --needs browser`). Every page and frame
// is served by a route registered after the liveness guard's, which makes it
// run first: nothing is resolved or fetched.
import { pass, fail, toolUnavailable } from './helpers.mjs';
import { checkUrlLiveness, framesPosting, installLivenessRouteGuard, newLivenessPage } from '../liveness-browser.mjs';

console.log('\nliveness-browser — embedded ATS frames and shadow roots');

const ID = 'd9f6d354-2473-4af3-92c8-608de3e6977b';
const GH_ID = '6275633004';
const POSTING = `<p>${'Founding Engineer. '.repeat(30)}</p>`;
const html = (body, head = '') => `<!doctype html><html><head>${head}</head><body>${body}</body></html>`;
const APPLY_FORM = html('<form><button type="submit">Submit Application</button></form>');

// framesPosting: the id must be a whole path segment or a whole query value.
const framesCases = [
  [`https://jobs.ashbyhq.com/acme/${ID}/application?embed=js`, ID, true, 'Ashby embed path'],
  [`https://job-boards.greenhouse.io/embed/job_app?for=acme&token=${GH_ID}`, GH_ID, true, 'Greenhouse embed token'],
  [`https://tracker.example/pixel?url=${encodeURIComponent(`https://careers.example.com/job-detail/${GH_ID}/`)}`, GH_ID, false, 'tracker with the page address encoded in a parameter'],
  [`https://ads.example/slot/${GH_ID}0`, GH_ID, false, 'a longer number containing the id'],
  ['https://ads.example/widget', GH_ID, false, 'a frame that names no posting'],
  [`https://jobs.ashbyhq.com/acme/${ID}`, null, false, 'no posting id to match'],
  ['about:blank', ID, false, 'about:blank'],
];
for (const [url, id, want, label] of framesCases) {
  if (framesPosting(url, id) === want) pass(`framesPosting: ${label} → ${want}`);
  else fail(`framesPosting: ${label} → ${!want} (want ${want})`);
}

let browser;
try {
  const { chromium } = await import('playwright');
  try {
    browser = await chromium.launch({ headless: true });
  } catch (e) {
    toolUnavailable('browser', `embedded ATS checks skipped: Chromium cannot launch (${e.message.split('\n')[0]})`);
  }
  if (browser) {
    const check = async (url, routes) => {
      const page = await newLivenessPage(browser);
      try {
        await installLivenessRouteGuard(page);
        for (const [pattern, body] of Object.entries(routes)) {
          await page.route(pattern, (route) => route.fulfill({ contentType: 'text/html', body }));
        }
        return await checkUrlLiveness(page, url);
      } finally {
        await page.context().close();
      }
    };

    // Ashby embed reached by ?ashby_jid=, as a careers page that embeds Ashby does.
    const ashbyPage = `https://careers.example.com/careers/opportunities?ashby_jid=${ID}`;
    const ashbyFrame = `https://jobs.ashbyhq.com/acme/${ID}/application?embed=js`;
    const ashby = await check(ashbyPage, {
      [ashbyPage]: html(`<main>${POSTING}<iframe src="${ashbyFrame}" width="600" height="300"></iframe></main>`),
      [ashbyFrame]: APPLY_FORM,
    });
    if (ashby.result === 'active' && ashby.code === 'apply_control_visible') {
      pass('an Apply control inside a cross-origin Ashby frame that names the posting reads active');
    } else {
      fail(`Ashby embed: ${JSON.stringify(ashby)}`);
    }

    // Greenhouse embed on a page whose path carries the id, as a careers page that embeds Greenhouse does.
    const ghPage = `https://careers.example.com/job-detail/${GH_ID}/`;
    const ghFrame = `https://job-boards.greenhouse.io/embed/job_app?for=acme&token=${GH_ID}`;
    const gh = await check(ghPage, {
      [ghPage]: html(`<main>${POSTING}<iframe src="${ghFrame}" width="600" height="300"></iframe></main>`),
      [ghFrame]: APPLY_FORM,
    });
    if (gh.result === 'active' && gh.code === 'apply_control_visible') {
      pass('an Apply control inside a cross-origin Greenhouse frame that names the posting reads active');
    } else {
      fail(`Greenhouse embed: ${JSON.stringify(gh)}`);
    }

    // The embedded frame's own Apply link to the posting, in the frame's
    // header, counts: it is judged against the frame's origin.
    const headerFrame = `https://jobs.ashbyhq.com/acme/${ID}`;
    const headerLink = await check(ashbyPage, {
      [ashbyPage]: html(`<main>${POSTING}<iframe src="${headerFrame}" width="600" height="300"></iframe></main>`),
      [headerFrame]: html(`<header><a href="/acme/${ID}/application">Apply for this job</a></header><p>Role</p>`),
    });
    if (headerLink.result === 'active' && headerLink.code === 'apply_control_visible') {
      pass("an embedded ATS frame's own Apply link in its header counts");
    } else {
      fail(`ATS frame header Apply link: ${JSON.stringify(headerLink)}`);
    }

    // A frame admitted by a query value keeps the page's full id segment, so
    // its own header link to /jobs/job-{id}/application still counts.
    const segPage = `https://careers.example.com/jobs/job-${GH_ID}`;
    const segFrame = `https://boards.example.net/jobs/job-${GH_ID}?token=${GH_ID}`;
    const seg = await check(segPage, {
      [segPage]: html(`<main>${POSTING}<iframe src="${segFrame}" width="600" height="300"></iframe></main>`),
      [segFrame]: html(`<header><a href="/jobs/job-${GH_ID}/application">Apply for this job</a></header><p>Role</p>`),
    });
    if (seg.result === 'active' && seg.code === 'apply_control_visible') {
      pass("a frame admitted by a query value keeps the full id segment for its own Apply link");
    } else {
      fail(`query-admitted frame with a full-segment Apply link: ${JSON.stringify(seg)}`);
    }

    // A frame admitted by a query value under a page whose segment is the
    // bare id (/job-detail/{id}) matches its own links against its own id
    // segment, so /org/job-{id}/application counts there too.
    const bareSegPage = `https://careers.example.com/job-detail/${GH_ID}`;
    const ownSegFrame = `https://boards.example.net/org/job-${GH_ID}?token=${GH_ID}`;
    const ownSeg = await check(bareSegPage, {
      [bareSegPage]: html(`<main>${POSTING}<iframe src="${ownSegFrame}" width="600" height="300"></iframe></main>`),
      [ownSegFrame]: html(`<header><a href="/org/job-${GH_ID}/application">Apply for this job</a></header><p>Role</p>`),
    });
    if (ownSeg.result === 'active' && ownSeg.code === 'apply_control_visible') {
      pass("a frame's own Apply link is matched against the frame's own id segment");
    } else {
      fail(`frame Apply link with its own id segment: ${JSON.stringify(ownSeg)}`);
    }

    // A cross-origin frame that does not name the posting is somebody else's
    // widget: its Apply button is not this posting's.
    const otherFrame = 'https://widgets.example.net/jobs-widget';
    const other = await check(ghPage, {
      [ghPage]: html(`<main>${POSTING}<iframe src="${otherFrame}" width="600" height="300"></iframe></main>`),
      [otherFrame]: APPLY_FORM,
    });
    if (other.result === 'uncertain' && other.code === 'no_apply_control') {
      pass('an Apply button in a cross-origin frame that does not name the posting is not read');
    } else {
      fail(`unrelated cross-origin frame: ${JSON.stringify(other)}`);
    }

    // A redirect that reissues the posting's id (UUID to number) lands on the
    // same posting, so its own Apply link in the header still counts.
    const oldUrl = `https://careers.example.com/careers/${ID}`;
    const newUrl = 'https://careers.example.com/careers/10069/engineer';
    const page = await newLivenessPage(browser);
    let reissued;
    try {
      await installLivenessRouteGuard(page);
      // A client-side redirect: a 302 fulfilled from a route is not followed
      // to the next route in this setup, and the verdict only needs the landed URL.
      await page.route((u) => u.href === oldUrl, (route) => route.fulfill({
        contentType: 'text/html',
        body: html(`<script>location.replace(${JSON.stringify(newUrl)})</script>`),
      }));
      await page.route((u) => u.href === newUrl, (route) => route.fulfill({
        contentType: 'text/html',
        body: html(`<header><a href="/careers/10069/apply">Apply</a></header><main>${POSTING}</main>`),
      }));
      reissued = await checkUrlLiveness(page, oldUrl);
    } finally {
      await page.context().close();
    }
    if (reissued.result === 'active' && reissued.code === 'apply_control_visible') {
      pass("after a reissued-id redirect, the posting's own Apply link in the header still counts");
    } else {
      fail(`reissued-id redirect with header Apply link: ${JSON.stringify(reissued)}`);
    }

    // After a reissued-id redirect, an embedded frame that names the
    // requested id keeps its own Apply link in its header.
    const movedFrom = `https://careers.example.com/careers/${ID}`;
    const movedTo = 'https://careers.example.com/careers/10070/engineer';
    const movedFrame = `https://jobs.ashbyhq.com/acme/${ID}`;
    const moved = await check(movedFrom, {
      [movedFrom]: html(`<script>location.replace(${JSON.stringify(movedTo)})</script>`),
      [movedTo]: html(`<main>${POSTING}<iframe src="${movedFrame}" width="600" height="300"></iframe></main>`),
      [movedFrame]: html(`<header><a href="/acme/${ID}/application">Apply for this job</a></header><p>Role</p>`),
    });
    if (moved.result === 'active' && moved.code === 'apply_control_visible') {
      pass("after a reissued-id redirect, an admitted frame's own header Apply link still counts");
    } else {
      fail(`reissued-id redirect with an admitted frame: ${JSON.stringify(moved)}`);
    }

    // A frame admitted by the landed id after it was reissued into a bare
    // segment keeps the ATS's job- spelling for its own Apply link.
    const bareTo = 'https://careers.example.com/careers/10071/engineer';
    const bareFrame = 'https://jobs.ashbyhq.com/acme/10071';
    const bareMoved = await check(movedFrom, {
      [movedFrom]: html(`<script>location.replace(${JSON.stringify(bareTo)})</script>`),
      [bareTo]: html(`<main>${POSTING}<iframe src="${bareFrame}" width="600" height="300"></iframe></main>`),
      [bareFrame]: html(`<header><a href="/acme/job-10071/application">Apply for this job</a></header><p>Role</p>`),
    });
    if (bareMoved.result === 'active' && bareMoved.code === 'apply_control_visible') {
      pass("after a reissued-id redirect, a frame admitted by the landed id keeps its job- Apply link");
    } else {
      fail(`reissued id into a bare segment, job- frame link: ${JSON.stringify(bareMoved)}`);
    }

    // A button eight shadow roots deep, the Salesforce Experience Cloud shape.
    const shadowUrl = 'https://careers.example.com/s/?recordId=a00000000000001';
    const NESTED = `<script>
      customElements.define('x-layer', class extends HTMLElement {
        connectedCallback() {
          const depth = Number(this.getAttribute('depth'));
          const inner = depth > 1
            ? '<x-layer depth="' + (depth - 1) + '" label="' + this.getAttribute('label') + '"></x-layer>'
            : '<button type="button">' + this.getAttribute('label') + '</button>';
          this.attachShadow({ mode: 'open' }).innerHTML = inner;
        }
      });
    </script>`;
    const deep = await check(shadowUrl, {
      [shadowUrl]: html(`<main>${POSTING}<x-layer depth="8" label="Apply for this Position"></x-layer></main>`, NESTED),
    });
    if (deep.result === 'active' && deep.code === 'apply_control_visible') {
      pass('a <button> eight open shadow roots deep reads as an Apply control');
    } else {
      fail(`nested shadow button: ${JSON.stringify(deep)}`);
    }

    // The chrome rule still holds through shadow roots: a shadow button whose
    // host sits in the page header is the site's own link.
    const chrome = await check(shadowUrl, {
      [shadowUrl]: html(`<header><x-layer depth="3" label="Apply"></x-layer></header><main>${POSTING}</main>`, NESTED),
    });
    if (chrome.result === 'uncertain' && chrome.code === 'no_apply_control') {
      pass('a shadow-root Apply button inside <header> is still page chrome');
    } else {
      fail(`shadow button in header: ${JSON.stringify(chrome)}`);
    }

    // A closure notice inside a shadow root is read too, so a closed posting
    // whose banner and Apply button both sit in components is not active.
    const closed = await check(shadowUrl, {
      [shadowUrl]: html(`<main>${POSTING}<x-layer depth="3" label="This job has expired"></x-layer><x-layer depth="3" label="Apply"></x-layer></main>`, NESTED),
    });
    if (closed.result === 'expired') {
      pass('a closure notice inside nested shadow roots outweighs a shadow-root Apply button');
    } else {
      fail(`shadow closure notice: ${JSON.stringify(closed)}`);
    }

    // Bare text directly in a shadow root is read; a hidden notice is not.
    const BARE = `<script>
      customElements.define('x-bare', class extends HTMLElement {
        connectedCallback() {
          this.attachShadow({ mode: 'open' }).innerHTML = this.getAttribute('notice') + '<button type="button">Apply</button>';
        }
      });
      customElements.define('x-hidden-notice', class extends HTMLElement {
        connectedCallback() {
          this.attachShadow({ mode: 'open' }).innerHTML = '<p hidden>This job has expired</p><div style="display:none">This job has expired</div><button type="button">Apply</button>';
        }
      });
    </script>`;
    const bare = await check(shadowUrl, {
      [shadowUrl]: html(`<main>${POSTING}<x-bare notice="This job has expired"></x-bare></main>`, BARE),
    });
    if (bare.result === 'expired') {
      pass('a closure notice written as bare text in a shadow root is read');
    } else {
      fail(`bare shadow-root closure text: ${JSON.stringify(bare)}`);
    }
    const hiddenNotice = await check(shadowUrl, {
      [shadowUrl]: html(`<main>${POSTING}<x-hidden-notice></x-hidden-notice><x-bare hidden notice="This job has expired"></x-bare></main>`, BARE),
    });
    if (hiddenNotice.result === 'active' && hiddenNotice.code === 'apply_control_visible') {
      pass('a hidden closure notice in a shadow root, or under a hidden host, does not close a live posting');
    } else {
      fail(`hidden shadow-root closure text: ${JSON.stringify(hiddenNotice)}`);
    }

    // A display: contents host has no boxes, so its ancestors decide: under
    // a display: none parent its shadow text is hidden; elsewhere it is read.
    const contentsHidden = await check(shadowUrl, {
      [shadowUrl]: html(`<main>${POSTING}<div style="display:none"><x-bare style="display:contents" notice="This job has expired"></x-bare></div><button type="button">Apply</button></main>`, BARE),
    });
    if (contentsHidden.result === 'active' && contentsHidden.code === 'apply_control_visible') {
      pass('a display: contents host under a display: none parent does not close a live posting');
    } else {
      fail(`display: contents host under a hidden parent: ${JSON.stringify(contentsHidden)}`);
    }
    // content-visibility: hidden skips its contents too: a display: contents
    // host under it, or the host itself, has its shadow text unread.
    for (const [label, markup] of [
      ['under a content-visibility: hidden parent', '<div style="content-visibility:hidden"><x-bare style="display:contents" notice="This job has expired"></x-bare></div>'],
      ['with content-visibility: hidden itself', '<x-bare style="display:block;content-visibility:hidden" notice="This job has expired"></x-bare>'],
    ]) {
      const skipped = await check(shadowUrl, {
        [shadowUrl]: html(`<main>${POSTING}${markup}<button type="button">Apply</button></main>`, BARE),
      });
      if (skipped.result === 'active' && skipped.code === 'apply_control_visible') {
        pass(`a shadow host ${label} does not close a live posting`);
      } else {
        fail(`shadow host ${label}: ${JSON.stringify(skipped)}`);
      }
    }
    // A closed <details> hides everything but its <summary>, through a
    // pseudo-element no ancestor style shows: a shadow host in the hidden part
    // is unread, one in the summary or in an open <details> is read.
    for (const [label, markup, expected] of [
      ['a display: contents host in a closed <details>', '<details><summary>More</summary><x-bare style="display:contents" notice="This job has expired"></x-bare></details>', 'active'],
      ['a block host in a closed <details>', '<details><summary>More</summary><x-bare style="display:block" notice="This job has expired"></x-bare></details>', 'active'],
      ['a host in the <summary> of a closed <details>', '<details><summary><x-bare style="display:contents" notice="This job has expired"></x-bare></summary><p>More</p></details>', 'expired'],
      ['a host in an open <details>', '<details open><summary>More</summary><x-bare style="display:contents" notice="This job has expired"></x-bare></details>', 'expired'],
    ]) {
      const result = await check(shadowUrl, {
        [shadowUrl]: html(`<main>${POSTING}${markup}<button type="button">Apply</button></main>`, BARE),
      });
      if (result.result === expected) {
        pass(`${label} reads ${expected}`);
      } else {
        fail(`${label}: ${JSON.stringify(result)}`);
      }
    }
    const contentsShown = await check(shadowUrl, {
      [shadowUrl]: html(`<main>${POSTING}<div><x-bare style="display:contents" notice="This job has expired"></x-bare></div></main>`, BARE),
    });
    if (contentsShown.result === 'expired') {
      pass('a closure notice in a visible display: contents host is still read');
    } else {
      fail(`display: contents host, visible: ${JSON.stringify(contentsShown)}`);
    }

    // A slotted host sits under its slot, not only its DOM parent: a hidden
    // container around the slot hides it.
    const SLOTS = `${BARE}<script>
      customElements.define('x-box', class extends HTMLElement {
        connectedCallback() {
          this.attachShadow({ mode: 'open' }).innerHTML = '<div style="' + this.getAttribute('box') + '"><slot></slot></div>';
        }
      });
    </script>`;
    const SLOTTED_NOTICE = '<x-bare style="display:contents" notice="This job has expired"></x-bare>';
    for (const [label, attrs, expected] of [
      ['slotted into a display: none container', 'box="display:none"', 'active'],
      ['slotted into a content-visibility: hidden container', 'box="content-visibility:hidden"', 'active'],
      ['slotted into a visible container', 'box=""', 'expired'],
    ]) {
      const result = await check(shadowUrl, {
        [shadowUrl]: html(`<main>${POSTING}<x-box ${attrs}>${SLOTTED_NOTICE}</x-box><button type="button">Apply</button></main>`, SLOTS),
      });
      if (result.result === expected) {
        pass(`a display: contents notice ${label} reads ${expected}`);
      } else {
        fail(`display: contents notice ${label}: ${JSON.stringify(result)}`);
      }
    }

    // visibility is inherited but a descendant can turn it back on, so a
    // hidden host hides its own text and not what opts back in.
    const VISIBILITY = `<script>
      customElements.define('x-veil', class extends HTMLElement {
        connectedCallback() { this.attachShadow({ mode: 'open' }).innerHTML = this.getAttribute('shadow'); }
      });
    </script>`;
    const SHOWN = '<p style=&quot;visibility:visible&quot;>This job has expired</p>';
    const HIDDEN = '<p>This job has expired</p>';
    for (const [label, markup, expected] of [
      ['a visible notice under a visibility: hidden host', `<x-veil style="display:block;visibility:hidden" shadow="${SHOWN}"></x-veil>`, 'expired'],
      ['a visible notice under a visibility: hidden wrapper', `<x-veil shadow="<div style=&quot;visibility:hidden&quot;>${SHOWN}</div>"></x-veil>`, 'expired'],
      ['a visible notice under a display: contents, visibility: hidden wrapper', `<x-veil shadow="<div style=&quot;display:contents;visibility:hidden&quot;>${SHOWN}</div>"></x-veil>`, 'expired'],
      ['a notice that inherits from a display: contents, visibility: hidden wrapper', `<x-veil shadow="<div style=&quot;display:contents;visibility:hidden&quot;>${HIDDEN}</div>"></x-veil>`, 'active'],
      ['a display: none notice in a display: contents wrapper', `<x-veil shadow="<div style=&quot;display:contents&quot;><p style=&quot;display:none&quot;>This job has expired</p></div>"></x-veil>`, 'active'],
      ['a closure notice after a shadow-root <br>', '<x-veil shadow="Sign in if you already have a profile <br>This job has expired"></x-veil>', 'expired'],
      ['a hidden break within a condition', '<x-veil shadow="Applications accepted until the <br style=&quot;visibility:hidden&quot;>position has been filled"></x-veil>', 'active'],
      ['a line break after until', '<x-veil shadow="Applications will be accepted until <br>the position has been filled"></x-veil>', 'active'],
      ['a wrapped once condition', '<x-veil shadow="We stop accepting applications once<br>the position has been filled"></x-veil>', 'active'],
      ['a separate notice after a condition', '<x-veil shadow="Apply until Friday.<br>The position has been filled"></x-veil>', 'expired'],
      ['a line break after the article', '<x-veil shadow="Applications accepted until the<br>position has been filled"></x-veil>', 'active'],
      ['a conditional sentence split by an inline element', '<x-veil shadow="Applications will be accepted until <span>the position</span> has been filled"></x-veil>', 'active'],
      ['a conditional sentence split inside a display: contents wrapper', `<x-veil shadow="<div style=&quot;display:contents&quot;>Applications will be accepted until <span>the position</span> has been filled</div>"></x-veil>`, 'active'],
      ['a closed display: contents <details> holding bare text', `<x-veil shadow="<details style=&quot;display:contents&quot;><summary>More</summary>This job has expired</details>"></x-veil>`, 'active'],
      ['bare text in the summary of a closed display: contents <details>', `<x-veil shadow="<details style=&quot;display:contents&quot;><summary>This job has expired</summary>More</details>"></x-veil>`, 'expired'],
      ['a notice that inherits visibility: hidden', `<x-veil style="display:block;visibility:hidden" shadow="${HIDDEN}"></x-veil>`, 'active'],
      ['bare text under a visibility: hidden host', '<x-veil style="display:block;visibility:hidden" shadow="This job has expired"></x-veil>', 'active'],
    ]) {
      const result = await check(shadowUrl, {
        [shadowUrl]: html(`<main>${POSTING}${markup}<button type="button">Apply</button></main>`, VISIBILITY),
      });
      if (result.result === expected) {
        pass(`${label} reads ${expected}`);
      } else {
        fail(`${label}: ${JSON.stringify(result)}`);
      }
    }

    // A button slotted into another component's <header> is page chrome too:
    // the climb follows the slot, not only the DOM parent.
    const SLOTTED = `<script>
      customElements.define('x-masthead', class extends HTMLElement {
        connectedCallback() { this.attachShadow({ mode: 'open' }).innerHTML = '<header><slot></slot></header>'; }
      });
      customElements.define('x-page', class extends HTMLElement {
        connectedCallback() {
          this.attachShadow({ mode: 'open' }).innerHTML = '<x-masthead><button type="button">Apply</button></x-masthead>';
        }
      });
    </script>`;
    const slotted = await check(shadowUrl, {
      [shadowUrl]: html(`<x-page></x-page><main>${POSTING}</main>`, SLOTTED),
    });
    if (slotted.result === 'uncertain' && slotted.code === 'no_apply_control') {
      pass('an Apply button slotted into a shadow-root <header> is still page chrome');
    } else {
      fail(`slotted button in shadow header: ${JSON.stringify(slotted)}`);
    }
  }
} catch (e) {
  fail(`embedded ATS tests crashed: ${e.message}`);
} finally {
  await browser?.close();
}
