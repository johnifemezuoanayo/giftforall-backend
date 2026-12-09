const express = require("express");
const ListingPage = require("../../models/ListingPage");
const Content = require("../../models/Content");
const Product = require("../../models/Product");
const slugify = require("../../utils/slugify");
const { productsForRule } = require("../../utils/productRules");

const router = express.Router();
const sections = ["gifts", "occasions", "discover", "unique-finds", "guides"];
const audiences = ["men", "women", "kids", "couples", "everyone"];

function textList(value) {
  return Array.isArray(value) ? value.map((item) => String(item).trim()).filter(Boolean) : [];
}

// Keeps only the rule settings the website understands.
function readRule(rule = {}) {
  const clean = {};
  const ruleAudiences = textList(rule.audiences).filter((item) => audiences.includes(item));
  if (ruleAudiences.length) clean.audiences = ruleAudiences;
  const interests = textList(rule.interests);
  if (interests.length) clean.interests = interests;
  const ids = textList(rule.ids);
  if (ids.length) clean.ids = ids;
  const maxPrice = Number(rule.maxPrice);
  if (rule.maxPrice !== undefined && rule.maxPrice !== null && rule.maxPrice !== "" && Number.isFinite(maxPrice) && maxPrice > 0) {
    clean.maxPrice = maxPrice;
  }
  if (rule.trending) clean.trending = true;
  if (rule.sort === "featured" || rule.sort === "newest") clean.sort = rule.sort;
  return clean;
}

// The header intro is a list of plain text pieces and { label, href } links.
function readIntro(intro) {
  if (!Array.isArray(intro)) return [];
  return intro
    .map((part) => {
      if (typeof part === "string") return part;
      if (part && part.label && part.href) return { label: String(part.label), href: String(part.href) };
      return null;
    })
    .filter((part) => part !== null && part !== "");
}

function readPageForm(body) {
  const feature = body.feature || {};
  const data = {
    section: sections.includes(body.section) ? body.section : "",
    slug: body.slug ? slugify(body.slug) : "",
    label: String(body.label || "").trim(),
    title: String(body.title || "").trim(),
    tagline: String(body.tagline || "").trim(),
    about: String(body.about || "").trim(),
    rule: readRule(body.rule),
    interests: textList(body.interests),
    related: textList(body.related),
    guideId: String(body.guideId || ""),
    body: typeof body.body === "string" ? body.body.trim() : textList(body.body),
    readTime: String(body.readTime || "3 min read").trim() || "3 min read",
    featured: body.section === "guides" && Boolean(body.featured),
    feature: {
      headline: String(feature.headline || "").trim(),
      highlight: String(feature.highlight || "").trim(),
      updated: String(feature.updated || "").trim(),
      image: { src: String(feature.image?.src || "").trim(), alt: String(feature.image?.alt || "").trim() },
      intro: readIntro(feature.intro),
    },
  };
  ["metaTitle", "gridTitle", "picksTitle"].forEach((field) => {
    const value = String(body[field] || "").trim();
    data[field] = value || undefined;
  });
  return data;
}

function checkPageForm(data) {
  if (!data.section) return "Pick which part of the site this page belongs to.";
  if (data.section === "guides" && !data.slug) return "Give this guide a link name.";
  if (!data.label) return "Give the page a short menu name.";
  if (!data.title) return "Give the page a title.";
  if (data.section !== "guides" && !data.feature.headline) return "Write a headline for the top of the page.";
  if (!data.feature.image.src) return "Add a header photo. The page can't show without one.";
  return null;
}

async function guideSlugExists(slug, pageId, articleId) {
  const articles = await Content.findOne({ key: "articles" }).lean();
  if (
    Array.isArray(articles?.value) &&
    articles.value.some((article) => article.id !== articleId && article.href === `/guides/${slug}`)
  ) {
    return true;
  }
  const filter = { section: "guides", slug };
  if (pageId) filter._id = { $ne: pageId };
  return Boolean(await ListingPage.exists(filter));
}

function contentArticleId(id) {
  return id.startsWith("article:") ? id.slice("article:".length) : null;
}

async function clearFeaturedGuides({ articleId = null, pageId = null } = {}) {
  const content = await Content.findOne({ key: "articles" });
  if (content && Array.isArray(content.value)) {
    let changed = false;
    content.value = content.value.map((article) => {
      if (article.href?.startsWith("/guides/") && article.id !== articleId && article.featured) {
        changed = true;
        return { ...article, featured: false };
      }
      return article;
    });
    if (changed) {
      content.markModified("value");
      await content.save();
    }
  }

  const pageFilter = { section: "guides" };
  if (pageId) pageFilter._id = { $ne: pageId };
  await ListingPage.updateMany(pageFilter, { $set: { featured: false } });
}

function articleAsPage(article, productCount = 0) {
  return {
    _id: `article:${article.id}`,
    isContentArticle: true,
    section: "guides",
    slug: article.href.replace(/^\/guides\//, ""),
    label: article.label,
    title: article.title,
    tagline: article.intro || "",
    body: article.body || [],
    readTime: article.readTime || "3 min read",
    featured: Boolean(article.featured),
    rule: article.rule || {},
    feature: { image: article.image || { src: "", alt: "" } },
    productCount,
  };
}

async function activeProducts() {
  return Product.find({ active: true }).sort({ position: 1, createdAt: 1 }).lean();
}

function productSummary(product) {
  return { _id: product._id, slug: product.slug, name: product.name, image: product.image, price: product.price };
}

router.get("/", async (req, res) => {
  const filter = req.query.section ? { section: req.query.section } : {};
  const [pages, products, articles] = await Promise.all([
    ListingPage.find(filter).sort({ position: 1 }).lean(),
    activeProducts(),
    Content.findOne({ key: "articles" }).lean(),
  ]);
  const guideArticles = (!req.query.section || req.query.section === "guides") && Array.isArray(articles?.value)
    ? articles.value.filter((article) => article.id && article.href?.startsWith("/guides/"))
    : [];
  const articleSlugs = new Set(guideArticles.map((article) => article.href.slice("/guides/".length)));
  const visiblePages = pages.filter((page) => !(page.section === "guides" && articleSlugs.has(page.slug)));
  res.json({
    pages: [
      ...visiblePages.map((page) => ({ ...page, productCount: productsForRule(products, page.rule || {}).length })),
      ...guideArticles.map((article) => articleAsPage(article, productsForRule(products, article.rule || {}).length)),
    ],
  });
});

// Shows which products a rule would pick, while the rule is still being edited.
router.post("/match", async (req, res) => {
  const products = await activeProducts();
  const matches = productsForRule(products, readRule(req.body.rule));
  res.json({ count: matches.length, sample: matches.slice(0, 8).map(productSummary) });
});

router.get("/:id", async (req, res) => {
  const articleId = contentArticleId(req.params.id);
  if (articleId) {
    const articles = await Content.findOne({ key: "articles" }).lean();
    const article = articles?.value?.find((item) => item.id === articleId && item.href?.startsWith("/guides/"));
    if (!article) return res.status(404).json({ message: "Guide not found" });
    return res.json({ page: articleAsPage(article) });
  }

  const page = await ListingPage.findById(req.params.id);
  if (!page) return res.status(404).json({ message: "Page not found" });
  res.json({ page });
});

router.post("/", async (req, res) => {
  const data = readPageForm(req.body);
  const problem = checkPageForm(data);
  if (problem) return res.status(400).json({ message: problem });
  if (data.section === "guides" && (await guideSlugExists(data.slug))) {
    return res.status(400).json({ message: "A guide with this web address already exists. Pick another link name." });
  }
  if (await ListingPage.exists({ section: data.section, slug: data.slug })) {
    return res.status(400).json({ message: "A page with this web address already exists. Pick another link name." });
  }

  if (data.section === "guides" && data.featured) await clearFeaturedGuides();

  const last = await ListingPage.findOne().sort({ position: -1 });
  data.position = last ? last.position + 1 : 1;

  const page = await ListingPage.create(data);
  res.status(201).json({ message: "Page created", page });
});

router.put("/:id", async (req, res) => {
  const articleId = contentArticleId(req.params.id);
  if (articleId) {
    let content = await Content.findOne({ key: "articles" });
    const article = content?.value?.find((item) => item.id === articleId && item.href?.startsWith("/guides/"));
    if (!article) return res.status(404).json({ message: "Guide not found" });

    const data = readPageForm(req.body);
    if (data.section !== "guides") {
      return res.status(400).json({ message: "Existing articles must remain in Gift guides." });
    }
    const problem = checkPageForm(data);
    if (problem) return res.status(400).json({ message: problem });
    if (article.href !== `/guides/${data.slug}` && (await guideSlugExists(data.slug, null, articleId))) {
      return res.status(400).json({ message: "A guide with this web address already exists. Pick another link name." });
    }

    if (data.featured) {
      await clearFeaturedGuides({ articleId });
      content = await Content.findOne({ key: "articles" });
    }

    const updatedArticle = {
      ...article,
      label: data.label,
      title: data.title,
      intro: data.tagline,
      href: `/guides/${data.slug}`,
      readTime: data.readTime,
      image: data.feature.image,
      rule: data.rule,
      body: data.body,
      featured: data.featured,
      manualProductOrder: Boolean(data.rule.ids?.length),
    };
    content.value = content.value.map((item) => (item.id === articleId ? updatedArticle : item));
    content.markModified("value");
    await content.save();
    return res.json({ message: "Guide updated", page: articleAsPage(updatedArticle) });
  }

  const page = await ListingPage.findById(req.params.id);
  if (!page) return res.status(404).json({ message: "Page not found" });

  const data = readPageForm(req.body);
  const problem = checkPageForm(data);
  if (problem) return res.status(400).json({ message: problem });
  if (data.section === "guides" && (await guideSlugExists(data.slug, page._id))) {
    return res.status(400).json({ message: "A guide with this web address already exists. Pick another link name." });
  }
  if (await ListingPage.exists({ section: data.section, slug: data.slug, _id: { $ne: page._id } })) {
    return res.status(400).json({ message: "A page with this web address already exists. Pick another link name." });
  }

  if (data.section === "guides" && data.featured) await clearFeaturedGuides({ pageId: page._id });

  page.set(data);
  ["metaTitle", "gridTitle", "picksTitle"].forEach((field) => {
    if (data[field] === undefined) page.set(field, undefined);
  });
  page.markModified("rule");
  page.markModified("feature");
  await page.save();
  res.json({ message: "Page updated", page });
});

router.delete("/:id", async (req, res) => {
  const articleId = contentArticleId(req.params.id);
  if (articleId) {
    const content = await Content.findOne({ key: "articles" });
    if (!content || !Array.isArray(content.value)) return res.status(404).json({ message: "Guide not found" });
    const remaining = content.value.filter((item) => item.id !== articleId || !item.href?.startsWith("/guides/"));
    if (remaining.length === content.value.length) return res.status(404).json({ message: "Guide not found" });
    content.value = remaining;
    content.markModified("value");
    await content.save();
    return res.json({ message: "Guide deleted" });
  }

  const page = await ListingPage.findByIdAndDelete(req.params.id);
  if (!page) return res.status(404).json({ message: "Page not found" });
  res.json({ message: "Page deleted" });
});

module.exports = router;
