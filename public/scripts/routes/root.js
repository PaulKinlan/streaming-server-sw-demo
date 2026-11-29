(function() {
  const isNode = typeof module !== 'undefined' && module.exports;

  let loadTemplate;
  let loadData;
  let getCompiledTemplate;
  let ConcatStream;
  let XmlDomParser;
  let NodeResponse;
  let NodeRequest;
  let nodeCaches;

  if (isNode) {
    const platform = require('../../scripts/platform/node.js');
    const common = require('../../scripts/platform/common.js');
    loadTemplate = platform.loadTemplate;
    loadData = platform.loadData;
    getCompiledTemplate = common.getCompiledTemplate;
    ConcatStream = common.ConcatStream;
    XmlDomParser = require('@xmldom/xmldom').DOMParser;
    NodeResponse = globalThis.Response;
    NodeRequest = globalThis.Request;
    nodeCaches = {
      open: () => Promise.resolve(undefined)
    };
  }

  const sanitize = (str) => {
    const tagsToReplace = {
      '&': '&amp;',
      '<': '&lt;',
      '>': '&gt;',
      '"': '&quot;',
      "'": '&#39;'
    };
    return String(str || '').replace(/[&<>"']/g, (tag) => tagsToReplace[tag] || tag);
  };

  const safeUrl = (url) => {
    const trimmed = String(url || '').trim();
    if (!trimmed) return '#';
    try {
      const parsed = new URL(trimmed);
      if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
        return parsed.href;
      }
    } catch {}
    return '#';
  };

  const findNode = (tagName, nodes) => {
    if (!nodes) return undefined;
    return Array.prototype.find.call(nodes, (n) => n.tagName === tagName);
  };

  const findNodes = (tagName, nodes) => {
    if (!nodes) return [];
    return Array.prototype.filter.call(nodes, (n) => n.tagName === tagName);
  };

  const convertAtomItemToJSON = (item) => {
    const getElementText = (tagName) => {
      const elements = findNodes(tagName, item.childNodes);
      if (elements && elements.length > 0) {
        return elements[0].textContent || '';
      }
      return '';
    };

    const getElementAttribute = (tagName, attribute) => {
      const elements = findNodes(tagName, item.childNodes);
      if (elements && elements.length > 0) {
        const preferred = elements.find((el) => {
          const relAttr = el.attributes && el.attributes.getNamedItem('rel');
          return !relAttr || relAttr.value === 'alternate';
        }) || elements[0];
        const attr = preferred.attributes && preferred.attributes.getNamedItem(attribute);
        return attr ? attr.value : '';
      }
      return '';
    };

    const title = getElementText('title');
    const description = getElementText('summary');
    const guid = getElementText('id');
    const pubDate = getElementText('updated');
    const author = getElementText('author');
    const link = safeUrl(getElementAttribute('link', 'href'));

    return {
      title: sanitize(title),
      guid: sanitize(guid),
      description: sanitize(description),
      pubDate: sanitize(pubDate),
      author: sanitize(author),
      link: sanitize(link)
    };
  };

  const convertRSSItemToJSON = (item) => {
    const getElementText = (tagName) => {
      const elements = findNodes(tagName, item.childNodes);
      if (elements && elements.length > 0) {
        return elements[0].textContent || '';
      }
      return '';
    };

    const title = getElementText('title');
    const description = getElementText('description');
    const guid = getElementText('guid');
    const pubDate = getElementText('pubDate');
    const author = getElementText('author');
    const link = safeUrl(getElementText('link'));

    return {
      title: sanitize(title),
      guid: sanitize(guid),
      description: sanitize(description),
      pubDate: sanitize(pubDate),
      author: sanitize(author),
      link: sanitize(link)
    };
  };

  const convertFeedItemsToJSON = (feedText) => {
    if (!feedText) return [];

    const ParserClass = isNode ? XmlDomParser : globalThis.DOMParser;
    if (!ParserClass) return [];

    let feed;
    try {
      const parser = new ParserClass({ onError: () => {} });
      feed = parser.parseFromString(feedText, 'application/xml');
    } catch {
      return [];
    }

    const documentElement = feed && feed.documentElement;
    if (!documentElement) return [];

    if (documentElement.nodeName === 'rss') {
      const channel = findNode('channel', documentElement.childNodes);
      if (!channel) return [];
      const items = findNodes('item', channel.childNodes);
      return items.map((item) => convertRSSItemToJSON(item));
    }
    if (documentElement.nodeName === 'feed') {
      const entries = findNodes('entry', documentElement.childNodes);
      return entries.map((entry) => convertAtomItemToJSON(entry));
    }
    return [];
  };

  const fetchCachedFeedData = (columnData) => {
    const cacheApi = isNode ? nodeCaches : caches;
    const ReqClass = isNode ? NodeRequest : Request;
    const origin = !isNode && typeof self !== 'undefined' && self.location ? self.location.origin : '';

    const resolveCache = (cache, url) => {
      if (!cache) return Promise.resolve(undefined);
      return cache.match(new ReqClass(url))
        .then((response) => (response ? response.text() : undefined))
        .catch(() => undefined);
    };

    const mapColumnsToCache = (cache, columns) => columns.map((column) => {
      const safeColumn = {
        name: sanitize(column.name),
        href: sanitize(safeUrl(column.href)),
        feedUrl: sanitize(safeUrl(column.feedUrl))
      };
      const proxyUrl = `${origin}/proxy?url=${encodeURIComponent(column.feedUrl)}`;
      return [safeColumn, resolveCache(cache, proxyUrl)];
    });

    const mapCacheToTemplate = (columns) => columns.map((column) => [
      column[0],
      column[1].then((items) => convertFeedItemsToJSON(items))
    ]);

    return cacheApi.open('data')
      .then((cache) => columnData.then((columns) => mapColumnsToCache(cache, columns)))
      .then((columns) => mapCacheToTemplate(columns));
  };

  const root = (dataPath, assetPath) => {
    const _loadData = isNode ? loadData : globalThis.loadData;
    const _loadTemplate = isNode ? loadTemplate : globalThis.loadTemplate;
    const _getCompiledTemplate = isNode ? getCompiledTemplate : globalThis.getCompiledTemplate;
    const _ConcatStream = isNode ? ConcatStream : globalThis.ConcatStream;
    const RespClass = isNode ? NodeResponse : Response;

    const columnData = _loadData(`${dataPath}columns.json`).then((r) => r.json());

    const headTemplate = _getCompiledTemplate(`${assetPath}templates/head.html`);
    const bodyTemplate = _getCompiledTemplate(`${assetPath}templates/body.html`);
    const jsonFeedData = fetchCachedFeedData(columnData);

    const headStream = headTemplate.then((render) => render({ columns: columnData }));
    const bodyStream = jsonFeedData.then((columns) => bodyTemplate.then((render) => render({ columns: columns })));
    const footStream = _loadTemplate(`${assetPath}templates/foot.html`);

    const concatStream = new _ConcatStream();

    headStream
      .then((stream) => stream.pipeTo(concatStream.writable, { preventClose: true }))
      .then(() => bodyStream)
      .then((stream) => stream.pipeTo(concatStream.writable, { preventClose: true }))
      .then(() => footStream)
      .then((stream) => stream.pipeTo(concatStream.writable))
      .catch((err) => concatStream.writable.abort(err).catch(() => {}));

    return Promise.resolve(new RespClass(concatStream.readable, {
      status: 200,
      headers: { 'Content-Type': 'text/html; charset=utf-8' }
    }));
  };

  if (isNode) {
    module.exports = {
      handler: root,
      convertFeedItemsToJSON: convertFeedItemsToJSON,
      sanitize: sanitize,
      safeUrl: safeUrl
    };
  } else {
    routes['root'] = root;
  }
})();
