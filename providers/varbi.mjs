// @ts-check
import { decodeEntities } from './_html-entities.mjs';

/** @typedef {import('./_types.js').Provider} Provider */
/** @typedef {import('./_types.js').PortalEntry} PortalEntry */
/** @typedef {import('./_types.js').Job} Job */

// Varbi provider for tracked_companies: each tenant has a public RSS feed.
const TENANT_HOST = /^([a-z0-9](?:[a-z0-9-]*[a-z0-9])?)\.varbi\.com$/;
const COMPANY_PREFIXES = [
  'Nya lediga jobb hos ',
  'New jobs at ',
  'Nye ledige stillinger hos ',
  'Nieuwe vacatures bij ',
  'Avoimet työpaikat: ',
];

/** @param {unknown} raw */
function resolveTenant(raw) {
  if (typeof raw !== 'string' || !raw.startsWith('https://')) return null;
  if (raw.slice('https://'.length).split('/', 1)[0].includes('@')) return null;

  let url;
  try {
    url = new URL(raw);
  } catch {
    return null;
  }
  if (url.protocol !== 'https:' || url.username || url.password || url.port) return null;
  const tenant = url.hostname.toLowerCase().match(TENANT_HOST)?.[1];
  return tenant && tenant !== 'www' ? tenant : null;
}

/** @param {PortalEntry} entry */
function resolveFeedUrl(entry) {
  const apiTenant = resolveTenant(entry?.api);
  const careersTenant = resolveTenant(entry?.careers_url);
  if (apiTenant && careersTenant && apiTenant !== careersTenant) return null;
  const tenant = apiTenant ?? careersTenant;
  return tenant ? { tenant, url: `https://${tenant}.varbi.com/what:rssfeed/` } : null;
}

/** @type {Provider} */
export default {
  id: 'varbi',

  detect(entry) {
    const feed = resolveFeedUrl(entry);
    return feed ? { url: feed.url } : null;
  },

  async fetch(entry, ctx) {
    const feed = resolveFeedUrl(entry);
    if (!feed) throw new Error('varbi: expected a valid HTTPS tenant URL with no conflicting tenant');
    const xml = await ctx.fetchText(feed.url, { redirect: 'error' });
    return parseVarbiFeed(xml, { tenant: feed.tenant, company: entry.name });
  },
};

/** @typedef {{ name: string, children: XmlElement[], text: string }} XmlElement */

const XML_NAME = String.raw`[:_\p{L}][:_\p{L}\p{M}\p{N}.\u00B7-]*`;
const XML_SPACE = String.raw`[ \t\r\n]`;
const XML_ATTRIBUTE = String.raw`(${XML_NAME})${XML_SPACE}*=${XML_SPACE}*(?:"[^"<]*"|'[^'<]*')`;
const XML_TOKENS = [
  /<!--[\s\S]*?-->/.source,
  /<!\[CDATA\[(?<cdata>[\s\S]*?)\]\]>/.source,
  String.raw`<\?(?<instruction>${XML_NAME})(?:${XML_SPACE}[\s\S]*?)?\?>`,
  String.raw`<\/(?<close>${XML_NAME})${XML_SPACE}*>`,
  String.raw`<(?<open>${XML_NAME})(?<attributes>(?:${XML_SPACE}+${XML_ATTRIBUTE})*)${XML_SPACE}*(?<empty>\/?)>`,
  /(?<text>[^<]+)/.source,
].join('|');
const XML_DECLARATION = new RegExp([
  String.raw`^<\?xml${XML_SPACE}+version${XML_SPACE}*=${XML_SPACE}*(?:"1\.[0-9]+"|'1\.[0-9]+')`,
  String.raw`(?:${XML_SPACE}+encoding${XML_SPACE}*=${XML_SPACE}*(?:"[A-Za-z][A-Za-z0-9._-]*"|'[A-Za-z][A-Za-z0-9._-]*'))?`,
  String.raw`(?:${XML_SPACE}+standalone${XML_SPACE}*=${XML_SPACE}*(?:"(?:yes|no)"|'(?:yes|no)'))?${XML_SPACE}*\?>$`,
].join(''));

function invalidFeed() {
  return new Error('varbi: response is not an RSS feed');
}

/**
 * Read the RSS element tree. Sticky matching keeps every token at the current
 * boundary, including comments, CDATA and tags with quoted attributes.
 * @param {string} xml
 */
function readRoot(xml) {
  const token = new RegExp(XML_TOKENS, 'uy');
  const attributeToken = new RegExp(XML_ATTRIBUTE, 'gu');
  /** @type {XmlElement[]} */
  const stack = [];
  /** @type {XmlElement | undefined} */
  let root;

  while (token.lastIndex < xml.length) {
    const match = token.exec(xml);
    if (!match?.groups) throw invalidFeed();
    const { cdata, instruction, close, open, attributes, empty, text } = match.groups;
    const parent = stack.at(-1);
    if (open !== undefined) {
      const names = Array.from(attributes.matchAll(attributeToken), (attribute) => attribute[1]);
      if (new Set(names).size !== names.length) throw invalidFeed();

      const element = { name: open, children: [], text: '' };
      if (parent) parent.children.push(element);
      else if (root) throw invalidFeed();
      else root = element;
      if (!empty) stack.push(element);
    } else if (close !== undefined) {
      if (stack.pop()?.name !== close) throw invalidFeed();
    } else if (cdata !== undefined) {
      if (!parent) throw invalidFeed();
      parent.text += cdata;
    } else if (text !== undefined) {
      if (text.includes(']]>') || (!parent && /[^ \t\r\n]/.test(text))) throw invalidFeed();
      if (parent) parent.text += decodeEntities(text);
    } else if (instruction?.toLowerCase() === 'xml') {
      if (match.index !== 0 || !XML_DECLARATION.test(match[0])) throw invalidFeed();
    } else if (instruction === undefined && /--|-$/.test(match[0].slice(4, -3))) {
      throw invalidFeed();
    }
  }

  if (stack.length) throw invalidFeed();
  return root;
}

/** @param {XmlElement} element @param {string} name */
function tagText(element, name) {
  return element.children.find((child) => child.name === name)?.text.trim() ?? '';
}

/** @param {string} value */
function toEpochMs(value) {
  if (!value) return undefined;
  const parsed = Date.parse(value);
  return Number.isNaN(parsed) ? undefined : parsed;
}

/**
 * Parse the direct items in a Varbi RSS channel. The channel title identifies
 * the employer, and the item link identifies the posting.
 * @param {unknown} xml
 * @param {{tenant: string, company?: string}} options
 * @returns {Job[]}
 */
export function parseVarbiFeed(xml, { tenant, company }) {
  if (typeof xml !== 'string' || !xml.trim()) throw invalidFeed();
  const root = readRoot(xml.replace(/^\uFEFF/, ''));
  const channel = root?.name === 'rss' && root.children.find((child) => child.name === 'channel');
  if (!channel) throw invalidFeed();

  const label = tagText(channel, 'title');
  const prefix = COMPANY_PREFIXES.find((phrase) => label.startsWith(phrase));
  const feedCompany = prefix ? label.slice(prefix.length).trim() : '';
  const name = feedCompany || (typeof company === 'string' ? company.trim() : '');

  if (!TENANT_HOST.test(`${tenant}.varbi.com`)) return [];
  const postingUrl = new RegExp(`^https://${tenant}\\.varbi\\.com/(en|se)/what:job/jobID:\\d+/?$`);
  const jobs = [];
  for (const item of channel.children) {
    if (item.name !== 'item') continue;
    const url = tagText(item, 'link');
    const title = tagText(item, 'title');
    if (!postingUrl.test(url) || !title) continue;

    const postedAt = toEpochMs(tagText(item, 'pubDate'));
    /** @type {Job} */
    const job = { title, company: name, location: '', url };
    if (postedAt !== undefined) job.postedAt = postedAt;
    jobs.push(job);
  }
  return jobs;
}
