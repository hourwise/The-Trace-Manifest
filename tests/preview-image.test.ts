import assert from "node:assert/strict";
import test from "node:test";
import {
  decodeHtmlEntities,
  extractPreviewImage,
  imageCredit,
  isGenericImage,
  isPrivateHost,
  MAX_IMAGE_URL_LENGTH,
  normalizeImageUrl,
} from "../src/lib/server/preview-image";

const page = "https://example.test/news/story-42";

function meta(attrs: string): string {
  return `<meta ${attrs}>`;
}

test("preview image preference: secure_url first, then og:image, og:image:url, twitter, then the legacy link", () => {
  const html = `<html><head>
    ${meta('property="og:image" content="https://cdn.test/plain.jpg"')}
    ${meta('property="og:image:secure_url" content="https://cdn.test/secure.jpg"')}
    ${meta('name="twitter:image" content="https://cdn.test/tw.jpg"')}
    <link rel="image_src" href="https://cdn.test/link.jpg">
  </head><body></body></html>`;
  assert.equal(extractPreviewImage(html, page), "https://cdn.test/secure.jpg");

  const withoutSecure = html.replace('property="og:image:secure_url" content="https://cdn.test/secure.jpg"', 'property="og:site_name" content="x"');
  assert.equal(extractPreviewImage(withoutSecure, page), "https://cdn.test/plain.jpg");

  assert.equal(
    extractPreviewImage(meta('property="og:image:url" content="https://cdn.test/ogurl.jpg"') + meta('name="twitter:image" content="https://cdn.test/tw.jpg"'), page),
    "https://cdn.test/ogurl.jpg",
  );
  assert.equal(
    extractPreviewImage(meta('name="twitter:image:src" content="https://cdn.test/twsrc.jpg"') + '<link rel="image_src" href="https://cdn.test/link.jpg">', page),
    "https://cdn.test/twsrc.jpg",
  );
  assert.equal(extractPreviewImage('<link rel="image_src" href="https://cdn.test/link.jpg">', page), "https://cdn.test/link.jpg");
});

test("attribute forms: single quotes, unquoted, uppercase, extra attributes, content before property", () => {
  assert.equal(
    extractPreviewImage('<META PROPERTY=\'og:image\' CONTENT=\'https://cdn.test/a.jpg\'>', page),
    "https://cdn.test/a.jpg",
  );
  assert.equal(
    extractPreviewImage('<meta content="https://cdn.test/b.jpg" data-astro="true" property="og:image">', page),
    "https://cdn.test/b.jpg",
  );
  assert.equal(
    extractPreviewImage('<link rel=image_src href=https://cdn.test/c.jpg>', page),
    "https://cdn.test/c.jpg",
  );
  assert.equal(extractPreviewImage('<link rel="preload image_src" href="https://cdn.test/d.jpg">', page), "https://cdn.test/d.jpg");
});

test("the first usable candidate wins; broken candidates are skipped", () => {
  const html = [
    meta('property="og:image" content=""'),
    meta('property="og:image" content="javascript:void(0)"'),
    meta('property="og:image" content="https://cdn.test/good.jpg"'),
    meta('property="og:image" content="https://cdn.test/never.jpg"'),
  ].join("");
  assert.equal(extractPreviewImage(html, page), "https://cdn.test/good.jpg");
});

test("HTML entities are decoded before use", () => {
  assert.equal(
    extractPreviewImage(meta('property="og:image" content="https://cdn.test/a.png?f=1&amp;s=2&#38;t=3&#x26;u=4"'), page),
    "https://cdn.test/a.png?f=1&s=2&t=3&u=4",
  );
  assert.equal(decodeHtmlEntities("&amp;&unknown;"), "&&unknown;");
});

test("relative and protocol-relative addresses resolve against the page", () => {
  assert.equal(extractPreviewImage(meta('property="og:image" content="/assets/a.png"'), page), "https://example.test/assets/a.png");
  assert.equal(extractPreviewImage(meta('property="og:image" content="//cdn.example.test/a.png"'), page), "https://cdn.example.test/a.png");
  assert.equal(extractPreviewImage(meta('property="og:image" content="./media/a.png"'), "https://example.test/news/story-42"), "https://example.test/news/media/a.png");
  assert.equal(extractPreviewImage(meta('property="og:image" content="a.png"'), "https://example.test/news/story-42"), "https://example.test/news/a.png");
  assert.equal(normalizeImageUrl("/assets/a.png"), null, "relative needs a page to resolve against");
});

test("http addresses are upgraded to https; everything else is refused", () => {
  assert.equal(normalizeImageUrl("http://cdn.test/a.png"), "https://cdn.test/a.png");
  assert.equal(normalizeImageUrl("data:image/png;base64,AAAA"), null);
  assert.equal(normalizeImageUrl("file:///etc/passwd"), null);
  assert.equal(normalizeImageUrl("javascript:alert(1)"), null);
  assert.equal(normalizeImageUrl("ftp://cdn.test/a.png"), null);
  assert.equal(normalizeImageUrl("https://user:secret@cdn.test/a.png"), null, "credentials are refused");
  assert.equal(normalizeImageUrl("https://cdn.test/a.png#fragment"), "https://cdn.test/a.png", "fragments are dropped");
  assert.equal(extractPreviewImage(meta('property="og:image" content=" data:image/png;base64,AAAA "'), page), null);
});

test("private and local hosts are refused, public ones allowed", () => {
  for (const host of [
    "localhost", "app.localhost", "printer.local", "db.internal", "dark.onion",
    "127.0.0.1", "0.0.0.0", "10.1.2.3", "192.168.0.9", "172.16.5.5", "169.254.1.1", "100.64.0.1",
    "[::1]", "[::]", "[fd12::1]", "[fe80::1]", "[::ffff:127.0.0.1]",
  ]) {
    assert.equal(isPrivateHost(host), true, `${host} must be private`);
    assert.equal(normalizeImageUrl(`http://${host}/a.png`), null, `${host} must not normalise`);
  }
  for (const host of ["cdn.example.test", "8.8.8.8", "1.1.1.1", "172.15.0.1", "[2606:4700::6810:84e5]"]) {
    assert.equal(isPrivateHost(host), false, `${host} must be public`);
    assert.match(normalizeImageUrl(`https://${host}/a.png`) ?? "", /a\.png$/);
  }
});

test("addresses over the length cap are refused", () => {
  const long = `https://cdn.test/${"a".repeat(MAX_IMAGE_URL_LENGTH)}`;
  assert.equal(long.length > MAX_IMAGE_URL_LENGTH, true);
  assert.equal(normalizeImageUrl(long), null);
  assert.equal(extractPreviewImage(meta('property="og:image" content="' + long + '"'), page), null);
  const atCap = `https://cdn.test/${"a".repeat(MAX_IMAGE_URL_LENGTH - "https://cdn.test/".length)}`;
  assert.equal(atCap.length, MAX_IMAGE_URL_LENGTH);
  assert.equal(normalizeImageUrl(atCap), atCap);
});

test("a page that publishes nothing yields null", () => {
  assert.equal(extractPreviewImage("", page), null);
  assert.equal(extractPreviewImage("<html><body><p>no images</p></body></html>", page), null);
  assert.equal(extractPreviewImage(meta('property="og:title" content="Only a title"') + '<link rel="stylesheet" href="/a.css">', page), null);
  assert.equal(extractPreviewImage(meta('property="og:image" alt="missing content"'), page), null);
});

test("generic site images are recognisable, article art is not", () => {
  for (const url of [
    "https://a.test/logo.png",
    "https://a.test/assets/site-logo@2x.png",
    "https://a.test/favicon.ico",
    "https://a.test/icon.svg",
    "https://a.test/images/placeholder.png",
    "https://a.test/img/default-social.png",
    "https://a.test/users/avatar/7.jpg",
    "https://a.test/team/jane-profile.jpg",
    "https://not a url",
  ]) {
    assert.equal(isGenericImage(url), true, `${url} must count as generic`);
  }
  for (const url of [
    "https://a.test/images/2026/report-photo.jpg",
    "https://a.test/media/open-model.png?width=1200",
    "https://a.test/blogosaurus.png",
    "https://a.test/catalogue.jpg",
    "https://a.test/news/loved-logos-story.webp",
  ]) {
    assert.equal(isGenericImage(url), false, `${url} must count as article art`);
  }
  // GitHub's generated card host is a real per-page image even when the repo is about logos.
  assert.equal(isGenericImage("https://opengraph.githubassets.com/abcdef/openai/logo-arena"), false);
});

test("the credit shows the display host", () => {
  assert.equal(imageCredit("https://www.bbc.co.uk/news/articles/a"), "bbc.co.uk");
  assert.equal(imageCredit("https://blogs.law.harvard.edu/x"), "blogs.law.harvard.edu");
  assert.equal(imageCredit("http://example.com/x"), "example.com", "legacy http pages still credit a host");
  assert.equal(imageCredit("ftp://example.com/x"), null);
  assert.equal(imageCredit("https://127.0.0.1/x"), null, "no credit for local hosts");
  assert.equal(imageCredit(""), null);
});

test("normalizeImageUrl keeps the stored form trim-and-validate safe", () => {
  assert.equal(normalizeImageUrl("  https://cdn.test/a.png\n"), "https://cdn.test/a.png");
  assert.equal(normalizeImageUrl("https://cdn.t est/a.png"), null);
  assert.equal(normalizeImageUrl(""), null);
  assert.equal(normalizeImageUrl("https://cdn.test/a.png".repeat(100)), null);
});
