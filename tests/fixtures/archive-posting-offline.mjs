// Preload for tests/archive-posting-cli.test.mjs: archive-posting.mjs launches
// its real browser, and every page it opens gets this posting instead of the
// network.
import { chromium } from 'playwright';

const body = `<title>Platform Engineer at Example</title><h1>Platform Engineer</h1>
<p>Build reliable services, support production operations and improve platform observability.
Work with engineering teams on software delivery and incident response.</p>`;

const launch = chromium.launch.bind(chromium);
chromium.launch = async (options) => {
  const browser = await launch(options);
  const newContext = browser.newContext.bind(browser);
  browser.newContext = async () => {
    const context = await newContext();
    const newPage = context.newPage.bind(context);
    context.newPage = async () => {
      const page = await newPage();
      const status = process.env.TEST_POSTING_STATUS ? Number(process.env.TEST_POSTING_STATUS) : 200;
      await page.route('**/*', (route) => route.fulfill({ status, contentType: 'text/html', body }));
      return page;
    };
    return context;
  };
  return browser;
};
