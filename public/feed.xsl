<?xml version="1.0" encoding="utf-8"?>
<xsl:stylesheet version="3.0" xmlns:xsl="http://www.w3.org/1999/XSL/Transform" xmlns:atom="http://www.w3.org/2005/Atom">
  <xsl:output method="html" version="1.0" encoding="UTF-8" indent="yes"/>
  <xsl:template match="/">
    <html xmlns="http://www.w3.org/1999/xhtml" lang="en">
      <head>
        <title><xsl:value-of select="/rss/channel/title"/> — RSS Feed</title>
        <meta name="viewport" content="width=device-width, initial-scale=1"/>
        <style>
          body{margin:0;background:#090d16;color:#e2e8f0;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;line-height:1.6;padding:24px 16px;}
          .wrap{max-width:780px;margin:0 auto;}
          .banner{background:#111827;border:1px solid #1f2937;border-left:4px solid #f59e0b;border-radius:10px;padding:20px 22px;margin-bottom:24px;}
          .eyebrow{font-size:11px;letter-spacing:0.14em;text-transform:uppercase;color:#f59e0b;font-weight:700;margin:0 0 6px;}
          h1{margin:0 0 8px;font-size:24px;color:#f8fafc;}
          .sub{margin:0 0 12px;color:#94a3b8;font-size:14px;}
          .hint{background:#0b1120;border:1px solid #1e293b;border-radius:6px;padding:10px 12px;font-size:13px;color:#cbd5e1;}
          .hint code{color:#38bdf8;}
          .nav{margin-top:12px;font-size:13px;}
          .nav a{color:#38bdf8;text-decoration:none;margin-right:14px;}
          .nav a:hover{text-decoration:underline;}
          .item{background:#111827;border:1px solid #1f2937;border-radius:10px;padding:16px 18px;margin-bottom:14px;}
          .item h2{margin:0 0 6px;font-size:17px;}
          .item h2 a{color:#f8fafc;text-decoration:none;}
          .item h2 a:hover{color:#f59e0b;text-decoration:underline;}
          .meta{font-size:12px;color:#94a3b8;margin-bottom:8px;}
          .pill{display:inline-block;background:#1e293b;color:#38bdf8;border-radius:4px;padding:1px 7px;margin-right:8px;text-transform:uppercase;font-size:10px;letter-spacing:0.06em;}
          .desc{margin:0;color:#cbd5e1;font-size:14px;}
        </style>
      </head>
      <body>
        <div class="wrap">
          <div class="banner">
            <p class="eyebrow">The Trace Manifest · Evidence-Linked RSS 2.0 Feed</p>
            <h1><xsl:value-of select="/rss/channel/title"/></h1>
            <p class="sub"><xsl:value-of select="/rss/channel/description"/></p>
            <div class="hint">
              <strong>Bring your own agent. We'll provide the evidence.</strong> Copy this URL into any RSS reader, research harness, or AI agent — or use <code>/api/v1/feed.json</code> &amp; <code>/llms.txt</code>.
            </div>
            <div class="nav">
              <a href="https://thetracemanifest.com/">Homepage</a>
              <a href="https://thetracemanifest.com/hardware">Rig Builder</a>
              <a href="https://thetracemanifest.com/models">Models</a>
              <a href="https://thetracemanifest.com/benchmarks">Benchmarks</a>
              <a href="https://thetracemanifest.com/feed">All Feeds</a>
            </div>
          </div>
          <xsl:for-each select="/rss/channel/item">
            <article class="item">
              <div class="meta">
                <xsl:if test="category"><span class="pill"><xsl:value-of select="category"/></span></xsl:if>
                <xsl:value-of select="pubDate"/>
              </div>
              <h2><a><xsl:attribute name="href"><xsl:value-of select="link"/></xsl:attribute><xsl:value-of select="title"/></a></h2>
              <p class="desc"><xsl:value-of select="description"/></p>
            </article>
          </xsl:for-each>
        </div>
      </body>
    </html>
  </xsl:template>
</xsl:stylesheet>
