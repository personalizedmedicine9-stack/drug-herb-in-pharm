import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "npm:@supabase/supabase-js@2";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, Authorization, X-Client-Info, Apikey",
};

// ─── Types ────────────────────────────────────────────────────────────────────

type EvidenceLevel = "High" | "Moderate" | "Low";
type JournalQuality = "High-impact journal" | "Medium-impact journal" | "Low/uncertain quality";
type RelevanceLabel = "HIGH" | "MEDIUM" | "LOW";
type SeverityLevel = "Major" | "Moderate" | "Minor" | "Unknown";
type InteractionType = "Pharmacokinetic" | "Pharmacodynamic" | "Mixed" | "Unknown";
type ClinicalRelevance = "Human Clinical" | "Animal/In Vitro" | "Unknown";
type EvidenceConsistency = "Consistent" | "Conflicting" | "Insufficient";
type ConfidenceLevel = "High" | "Moderate" | "Low";

interface StudyResult {
  title: string;
  source: "PubMed";
  pubmedLink: string;
  pmid: string;
  doi?: string;
  doiLink?: string;
  journal: string;
  pubYear: string;
  authors: string[];
  abstract: string;
  citationCount: number;
  studyType: string;
  evidenceLevel: EvidenceLevel;
  journalQuality: JournalQuality;
  relevanceLabel: RelevanceLabel;
  relevanceScore: number;
  compositeScore: number;
  fdaWarnings: string[];
  severity: SeverityLevel;
  interactionType: InteractionType;
  clinicalRelevance: ClinicalRelevance;
  confidence: ConfidenceLevel;
  interactionOutcome: string;
}

interface FdaDrugData {
  warnings: string[];
  interactions: string[];
  brandNames: string[];
}

interface SearchResponse {
  results: StudyResult[];
  total: number;
  sourcesUsed: string[];
  fdaData: FdaDrugData | null;
  topCitationCount: number;
  fromCache: boolean;
  evidenceConsistency?: EvidenceConsistency;
  noEvidenceMessage?: string;
  error?: string;
}

interface PharmacologyResponse {
  herb: string;
  pharmacological_actions: {
    name: string;
    pmids: string[];
    mechanisms: { name: string; pmids: string[] }[];
  }[];
  evidence_level: EvidenceLevel | "No Evidence";
  confidence: ConfidenceLevel;
  sourcesUsed: string[];
  noEvidenceMessage?: string;
  error?: string;
}

// ─── Herb alias expansion ─────────────────────────────────────────────────────

const HERB_ALIASES: Record<string, string[]> = {
  "ginkgo biloba": ["ginkgo", "EGb 761"],
  "ginseng": ["panax ginseng", "asian ginseng", "korean ginseng", "american ginseng", "ginsenoside"],
  "curcumin": ["curcumin", "turmeric", "curcuma longa", "diferuloylmethane"],
  "st. john's wort": ["hypericum perforatum", "saint john's wort", "hypericin", "hyperforin", "st john wort"],
  "garlic": ["allium sativum", "allicin"],
  "echinacea": ["echinacea purpurea", "echinacea angustifolia", "coneflower"],
  "valerian": ["valeriana officinalis"],
  "milk thistle": ["silybum marianum", "silymarin"],
  "kava": ["piper methysticum", "kavalactone"],
  "black cohosh": ["actaea racemosa", "cimicifuga"],
  "ginger": ["zingiber officinale", "gingerol"],
  "licorice": ["glycyrrhiza glabra", "glycyrrhizin"],
  "green tea": ["camellia sinensis", "epigallocatechin", "egcg"],
  "berberine": ["berberis vulgaris"],
  "ashwagandha": ["withania somnifera", "withanolide"],
};

function expandHerb(herb: string): string[] {
  const lower = herb.toLowerCase();
  for (const [canonical, aliases] of Object.entries(HERB_ALIASES)) {
    if (lower.includes(canonical) || aliases.some((a) => lower.includes(a.toLowerCase()))) {
      return [canonical, ...aliases];
    }
  }
  return [herb];
}

function buildCacheKey(drug: string, herb: string): string {
  return `${drug.toLowerCase().trim()}::${herb.toLowerCase().trim()}`;
}

function buildPharmaCacheKey(herb: string): string {
  return `pharma::${herb.toLowerCase().trim()}`;
}

// ─── Journal classification ───────────────────────────────────────────────────

const HIGH_IMPACT_JOURNALS = [
  "new england journal of medicine", "nejm", "lancet", "jama", "bmj",
  "nature", "science", "cell", "annals of internal medicine",
  "circulation", "journal of the american college of cardiology",
  "clinical pharmacology", "british journal of clinical pharmacology",
  "european journal of clinical pharmacology", "drug metabolism",
  "pharmacotherapy", "journal of clinical pharmacology",
  "phytomedicine", "journal of ethnopharmacology",
  "american journal of medicine", "archives of internal medicine",
  "clinical pharmacokinetics", "drug safety", "drug metabolism and disposition",
  "british journal of pharmacology",
];

const MEDIUM_IMPACT_JOURNALS = [
  "plos", "evidence-based complementary", "complementary therapies",
  "alternative medicine", "integrative medicine", "herbal medicine",
  "natural product", "phytotherapy", "pharmacognosy",
  "journal of herbal pharmacotherapy", "plants",
  "frontiers in pharmacology", "molecules", "nutrients",
  "international journal of molecular sciences", "biomedicines",
];

function classifyJournalQuality(journal: string): JournalQuality {
  const lower = journal.toLowerCase();
  if (HIGH_IMPACT_JOURNALS.some((j) => lower.includes(j))) return "High-impact journal";
  if (MEDIUM_IMPACT_JOURNALS.some((j) => lower.includes(j))) return "Medium-impact journal";
  return "Low/uncertain quality";
}

// ─── Study type detection ─────────────────────────────────────────────────────

function classifyStudyType(title: string, abstract: string): string {
  const text = (title + " " + abstract).toLowerCase();
  if (text.includes("meta-analysis") || text.includes("meta analysis")) return "Meta-analysis";
  if (text.includes("systematic review")) return "Systematic Review";
  if (text.includes("randomized controlled") || text.includes("randomised controlled") || /\brct\b/.test(text)) return "Randomized Controlled Trial";
  if (text.includes("cohort study") || text.includes("prospective study") || text.includes("retrospective study")) return "Cohort Study";
  if (text.includes("case-control") || text.includes("case control")) return "Case-Control";
  if (text.includes("case report") || text.includes("case series")) return "Case Report";
  if (text.includes("narrative review") || text.includes("literature review")) return "Narrative Review";
  if (/\brat\b|\brats\b|\bmice\b|\bmouse\b|\bmurine\b|\brodent\b|\bin vivo\b/.test(text)) return "Animal Study";
  if (text.includes("in vitro") || text.includes("cell line") || text.includes("cell culture")) return "In Vitro";
  if (text.includes("pharmacokinetic") || /\bcyp\d+\b/.test(text) || /\benzyme\b/.test(text) || text.includes("mechanism")) return "Mechanistic Study";
  return "Narrative Review";
}

function classifyEvidenceLevel(studyType: string): EvidenceLevel {
  if (["Meta-analysis", "Systematic Review", "Randomized Controlled Trial"].includes(studyType)) return "High";
  if (["Cohort Study", "Case-Control"].includes(studyType)) return "Moderate";
  return "Low";
}

// ─── Severity classification (based on clinical outcome keywords) ─────────────

function classifySeverity(title: string, abstract: string): SeverityLevel {
  const text = (title + " " + abstract).toLowerCase();
  
  if (
    text.includes("no significant") ||
    text.includes("no interaction") ||
    text.includes("no effect")
  ) return "Unknown";

  const majorTerms = [
    "bleeding", "hemorrhage", "toxicity", "death", "fatal", "life-threatening",
    "hospitalization", "serious adverse", "major", "contraindicated",
    "serotonin syndrome", "QT prolongation", "arrhythmia", "thromboembolism",
    "renal failure", "hepatotoxicity", "severe", "overdose",
  ];
  const moderateTerms = [
    "increased risk", "reduced efficacy", "altered bioavailability", "significant",
    "clinically relevant", "dose adjustment", "monitor", "caution", "moderate",
    "decreased plasma", "increased plasma", "pharmacokinetic interaction",
  ];
  const minorTerms = [
    "mild", "minor", "slight", "minimal", "no clinically",
    "negligible", "theoretical", "unlikely",
  ];
  if (majorTerms.some((t) => text.includes(t))) return "Major";
  if (moderateTerms.some((t) => text.includes(t))) return "Moderate";
  if (minorTerms.some((t) => text.includes(t))) return "Minor";
  return "Unknown";
}

// ─── Interaction type (PK vs PD) ─────────────────────────────────────────────

function classifyInteractionType(title: string, abstract: string): InteractionType {
  const text = (title + " " + abstract).toLowerCase();
  const pkTerms = [
    "pharmacokinetic", "p-glycoprotein", "bioavailability", "absorption",
    "metabolism", "clearance", "half-life", "auc", "cmax", "cytochrome",
    "enzyme induction", "enzyme inhibition", "transporter",
  ];
  const pdTerms = [
    "pharmacodynamic", "additive", "synergistic", "antagonistic", "receptor",
    "anticoagulant effect", "sedation", "bleeding time", "platelet",
    "blood pressure", "heart rate", "serotonin", "dopamine",
  ];
  const hasPK = pkTerms.some((t) => text.includes(t)) || /\bcyp\d+\b/.test(text);
  const hasPD = pdTerms.some((t) => text.includes(t));
  if (hasPK && hasPD) return "Mixed";
  if (hasPK) return "Pharmacokinetic";
  if (hasPD) return "Pharmacodynamic";
  return "Unknown";
}

function classifyInteractionOutcome(text: string) {
  const t = text.toLowerCase();

  if (
    t.includes("no significant") ||
    t.includes("no interaction") ||
    t.includes("no effect") ||
    t.includes("did not affect") ||
    t.includes("no change")
  ) {
    return "No significant interaction";
  }

  if (
    (t.includes("increase") || t.includes("enhance") || t.includes("elevate")) &&
    (t.includes("plasma") || t.includes("concentration") || t.includes("level") || t.includes("exposure"))
  ) {
    return "Increased drug levels";
  }

  if (
    (t.includes("decrease") || t.includes("reduce") || t.includes("lower")) &&
    (t.includes("bioavailability") || t.includes("concentration") || t.includes("level") || t.includes("exposure"))
  ) {
    return "Reduced drug levels";
  }

  if (
    t.includes("bleeding") &&
    !t.includes("no bleeding") &&
    !t.includes("reduced bleeding")
  ) {
    return "Increased bleeding risk";
  }

  return "Unclear";
}

// ─── Clinical relevance (human vs animal/in vitro) ───────────────────────────

function classifyClinicalRelevance(studyType: string): ClinicalRelevance {
  if (["Animal Study", "In Vitro", "Mechanistic Study"].includes(studyType)) return "Animal/In Vitro";
  if (["Meta-analysis", "Systematic Review", "Randomized Controlled Trial", "Cohort Study", "Case-Control", "Case Report"].includes(studyType)) return "Human Clinical";
  return "Unknown";
}

// ─── Confidence: clarity and consistency of findings in abstract ──────────────

function assessConfidence(abstract: string, evidenceLevel: EvidenceLevel, citationCount: number): ConfidenceLevel {
  const text = abstract.toLowerCase();
  const clearPositive = ["significantly", "demonstrated", "confirmed", "established", "strong evidence", "clearly"].some((t) => text.includes(t));
  const clearNegative = ["no significant", "no evidence", "no interaction", "not significant", "inconclusive"].some((t) => text.includes(t));
  const uncertain = ["may", "might", "possible", "unclear", "limited", "warrants further", "pilot"].some((t) => text.includes(t));

  if (evidenceLevel === "High" && (clearPositive || clearNegative) && citationCount >= 10) return "High";
  if (evidenceLevel === "High" && !uncertain) return "Moderate";
  if (uncertain || evidenceLevel === "Low") return "Low";
  return "Moderate";
}

// ─── Conflict detection across result set ────────────────────────────────────

function detectEvidenceConsistency(results: StudyResult[]): EvidenceConsistency {
  if (results.length === 0) return "Insufficient";

  const highEvidenceCount = results.filter((r) => r.evidenceLevel === "High").length;
  if (highEvidenceCount === 0 && results.length < 3) return "Insufficient";

  const text = results.map((r) => (r.title + " " + r.abstract).toLowerCase());

  const interactionPresent = text.filter((t) =>
    ["interaction", "significant effect", "altered", "increased", "decreased", "inhibit", "induce"].some((kw) => t.includes(kw))
  ).length;

  const noInteraction = text.filter((t) =>
    ["no significant", "no interaction", "no clinically", "no effect", "no evidence of interaction"].some((kw) => t.includes(kw))
  ).length;

  if (interactionPresent > 0 && noInteraction > 0) return "Conflicting";
  return "Consistent";
}

// ─── Scoring ──────────────────────────────────────────────────────────────────

const CURRENT_YEAR = 2026;

function scoreRelevance(title: string, abstract: string, drug: string, herb: string): number {
  const tl = title.toLowerCase();
  const al = abstract.toLowerCase();
  const dl = drug.toLowerCase();
  const herbTerms = expandHerb(herb).map((t) => t.toLowerCase());
  let s = 0;
  if (tl.includes(dl)) s += 40;
  if (herbTerms.some((t) => tl.includes(t))) s += 40;
  if (tl.includes("interaction")) s += 20;
  if (tl.includes("pharmacokinetic")) s += 10;
  if (al.includes(dl)) s += 15;
  if (herbTerms.some((t) => al.includes(t))) s += 15;
  if (al.includes("interaction")) s += 5;
  return s;
}

function labelRelevance(score: number): RelevanceLabel {
  if (score >= 90) return "HIGH";
  if (score >= 40) return "MEDIUM";
  return "LOW";
}

const STUDY_TYPE_SCORE: Record<string, number> = {
  "Meta-analysis": 50,
  "Systematic Review": 45,
  "Randomized Controlled Trial": 40,
  "Cohort Study": 30,
  "Case-Control": 25,
  "Case Report": 15,
  "Mechanistic Study": 15,
  "Narrative Review": 10,
  "Animal Study": 10,
  "In Vitro": 8,
};

function compositeScore(
  studyType: string,
  citationCount: number,
  pubYear: string,
  relevanceScore: number,
  clinicalRelevance: ClinicalRelevance
): number {
  const typeScore = STUDY_TYPE_SCORE[studyType] ?? 10;
  const clinicalBonus = clinicalRelevance === "Human Clinical" ? 8 : 0;
  const citScore = citationCount > 0 ? Math.min(30, Math.log10(citationCount + 1) * 15) : 0;
  const year = parseInt(pubYear) || 0;
  const age = year > 0 ? Math.max(0, CURRENT_YEAR - year) : 20;
  const recencyScore = age <= 2 ? 10 : age <= 5 ? 7 : age <= 10 ? 4 : age <= 15 ? 2 : 0;
  const relScore = Math.min(10, relevanceScore / 14);
  return Math.round(typeScore + clinicalBonus + citScore + recencyScore + relScore);
}

// ─── PubMed ───────────────────────────────────────────────────────────────────

interface RawArticle {
  pmid: string;
  title: string;
  journal: string;
  pubYear: string;
  authors: string[];
  abstract: string;
}

async function fetchPubMedIds(query: string, maxResults = 25): Promise<string[]> {
  const primaryUrl = `https://eutils.ncbi.nlm.nih.gov/entrez/eutils/esearch.fcgi?db=pubmed&term=${encodeURIComponent(query)}&retmax=${maxResults}&retmode=json&sort=relevance`;
  const res = await fetch(primaryUrl, { headers: { "User-Agent": "DrugHerbResearchPlatform/4.0" } });
  if (!res.ok) return [];
  const data = await res.json();
  return data?.esearchresult?.idlist ?? [];
}

async function fetchPubMedDetails(ids: string[]): Promise<RawArticle[]> {
  if (!ids.length) return [];
  const url = `https://eutils.ncbi.nlm.nih.gov/entrez/eutils/efetch.fcgi?db=pubmed&id=${ids.join(",")}&retmode=xml`;
  const res = await fetch(url, { headers: { "User-Agent": "DrugHerbResearchPlatform/4.0" } });
  if (!res.ok) return [];
  const xml = await res.text();
  return parsePubMedXML(xml);
}

function parsePubMedXML(xml: string): RawArticle[] {
  const articles: RawArticle[] = [];
  const chunks = xml.match(/<PubmedArticle>[\s\S]*?<\/PubmedArticle>/g) ?? [];
  for (const chunk of chunks) {
    const pmid = chunk.match(/<PMID[^>]*>(\d+)<\/PMID>/)?.[1] ?? "";
    const title = chunk.match(/<ArticleTitle>([\s\S]*?)<\/ArticleTitle>/)?.[1]?.replace(/<[^>]+>/g, "").trim() ?? "";
    const journal =
      chunk.match(/<ISOAbbreviation>([\s\S]*?)<\/ISOAbbreviation>/)?.[1]?.replace(/<[^>]+>/g, "").trim() ??
      chunk.match(/<Journal>[\s\S]*?<Title>([\s\S]*?)<\/Title>/)?.[1]?.replace(/<[^>]+>/g, "").trim() ??
      "";
    const pubYear = chunk.match(/<PubDate>[\s\S]*?<Year>(\d{4})<\/Year>/)?.[1] ?? "";
    const authors = [...chunk.matchAll(/<LastName>([\s\S]*?)<\/LastName>/g)].slice(0, 6).map((m) => m[1].trim());
    const abstractParts = [...chunk.matchAll(/<AbstractText[^>]*>([\s\S]*?)<\/AbstractText>/g)];
    const abstract = abstractParts.map((m) => m[1].replace(/<[^>]+>/g, "").trim()).join(" ");
    if (pmid && title) articles.push({ pmid, title, journal, pubYear, authors, abstract });
  }
  return articles;
}

// ─── CrossRef ─────────────────────────────────────────────────────────────────

async function fetchDoi(title: string): Promise<string | undefined> {
  try {
    const q = encodeURIComponent(title.slice(0, 120));
    const url = `https://api.crossref.org/works?query.title=${q}&rows=1&select=DOI,title&mailto=research@example.com`;
    const res = await fetch(url, { headers: { "User-Agent": "DrugHerbResearchPlatform/4.0" } });
    if (!res.ok) return undefined;
    const data = await res.json();
    const item = data?.message?.items?.[0];
    if (!item?.DOI) return undefined;
    const returned = (item.title?.[0] ?? "").toLowerCase();
    const words = title.toLowerCase().split(/\s+/).slice(0, 8);
    if (words.filter((w) => returned.includes(w)).length < 4) return undefined;
    return item.DOI as string;
  } catch {
    return undefined;
  }
}

// ─── OpenAlex ─────────────────────────────────────────────────────────────────

async function fetchCitations(doi?: string, title?: string): Promise<number> {
  try {
    let url: string;
    if (doi) {
      url = `https://api.openalex.org/works/doi:${encodeURIComponent(doi)}?select=cited_by_count`;
      const res = await fetch(url, { headers: { "User-Agent": "DrugHerbResearchPlatform/4.0" } });
      if (!res.ok) return 0;
      return (await res.json())?.cited_by_count ?? 0;
    }
    if (title) {
      url = `https://api.openalex.org/works?filter=title.search:${encodeURIComponent(title.slice(0, 100))}&select=cited_by_count&per_page=1`;
      const res = await fetch(url, { headers: { "User-Agent": "DrugHerbResearchPlatform/4.0" } });
      if (!res.ok) return 0;
      return (await res.json())?.results?.[0]?.cited_by_count ?? 0;
    }
    return 0;
  } catch {
    return 0;
  }
}

// ─── OpenFDA ──────────────────────────────────────────────────────────────────

async function fetchFdaData(drug: string): Promise<FdaDrugData | null> {
  try {
    const q = encodeURIComponent(drug);
    const url = `https://api.fda.gov/drug/label.json?search=openfda.generic_name:"${q}"+openfda.brand_name:"${q}"&limit=1`;
    const res = await fetch(url, { headers: { "User-Agent": "DrugHerbResearchPlatform/4.0" } });
    if (!res.ok) return null;
    const data = await res.json();
    const result = data?.results?.[0];
    if (!result) return null;

    const warnings: string[] = [];
    if (result.boxed_warning) {
      warnings.push(...(result.boxed_warning as string[]).slice(0, 1).map((w: string) => "BOXED WARNING: " + w.slice(0, 400)));
    }
    if (result.warnings) {
      warnings.push(...(result.warnings as string[]).slice(0, 2).map((w: string) => w.slice(0, 400)));
    }
    const interactions: string[] = result.drug_interactions
      ? (result.drug_interactions as string[]).slice(0, 2).map((i: string) => i.slice(0, 400))
      : [];
    const brandNames: string[] = result.openfda?.brand_name?.slice(0, 4) ?? [];

    return { warnings, interactions, brandNames };
  } catch {
    return null;
  }
}

// ─── Article enrichment ───────────────────────────────────────────────────────

async function enrichArticle(
  article: RawArticle,
  drug: string,
  herb: string,
  fdaWarnings: string[]
): Promise<StudyResult> {
  const studyType = classifyStudyType(article.title, article.abstract);
  const relevanceScore = scoreRelevance(article.title, article.abstract, drug, herb);
  const clinicalRelevance = classifyClinicalRelevance(studyType);

  const [doi, citationCount] = await Promise.all([
    fetchDoi(article.title),
    fetchCitations(undefined, article.title),
  ]);

  const evidenceLevel = classifyEvidenceLevel(studyType);
  const confidence = assessConfidence(article.abstract, evidenceLevel, citationCount);
  const cs = compositeScore(studyType, citationCount, article.pubYear, relevanceScore, clinicalRelevance);

  const outcome = classifyInteractionOutcome(article.title + " " + article.abstract);
  let severity = classifySeverity(article.title, article.abstract);

  if (outcome === "No significant interaction") {
    severity = "Unknown";
  }

  return {
    title: article.title,
    source: "PubMed",
    pubmedLink: `https://pubmed.ncbi.nlm.nih.gov/${article.pmid}/`,
    pmid: article.pmid,
    doi,
    doiLink: doi ? `https://doi.org/${doi}` : undefined,
    journal: article.journal || "Unknown Journal",
    pubYear: article.pubYear,
    authors: article.authors,
    abstract: article.abstract,
    citationCount,
    studyType,
    evidenceLevel,
    journalQuality: classifyJournalQuality(article.journal),
    relevanceLabel: labelRelevance(relevanceScore),
    relevanceScore,
    compositeScore: cs,
    fdaWarnings,
    severity,
    interactionType: classifyInteractionType(article.title, article.abstract),
    clinicalRelevance,
    confidence,
    interactionOutcome: outcome,
  };
}

// ─── Deduplication (by PMID + similar title) ─────────────────────────────────

function normalizeTitle(title: string): string {
  return title.toLowerCase().replace(/[^a-z0-9\s]/g, "").replace(/\s+/g, " ").trim();
}

function deduplicateResults(results: StudyResult[]): StudyResult[] {
  const seenPmid = new Set<string>();
  const seenTitles: string[] = [];
  const out: StudyResult[] = [];

  for (const r of results) {
    if (seenPmid.has(r.pmid)) continue;
    const norm = normalizeTitle(r.title);
    if (seenTitles.some((t) => t.slice(0, 60) === norm.slice(0, 60))) continue;
    seenPmid.add(r.pmid);
    seenTitles.push(norm);
    out.push(r);
  }
  return out;
}

// ─── Pharmacology extraction ──────────────────────────────────────────────────

const PHARMACOLOGICAL_ACTIONS = [
  "anti-inflammatory", "antioxidant", "antimicrobial", "antifungal", "antiviral",
  "anticoagulant", "antiplatelet", "antidiabetic", "antihypertensive", "anticancer",
  "hepatoprotective", "neuroprotective", "cardioprotective", "immunomodulatory",
  "anxiolytic", "sedative", "analgesic", "antipyretic", "adaptogenic",
  "antispasmodic", "diuretic", "expectorant", "astringent", "estrogenic",
];

const MECHANISM_KEYWORDS = [
  "nf-kb", "nf-κb", "cyp3a4", "cyp2d6", "cyp2c9", "cyp2c19", "cyp1a2",
  "p-glycoprotein", "cox-2", "cox-1",
  "tnf-alpha", "il-6", "il-1", "mtor", "pi3k", "mapk", "erk",
  "jak-stat", "nrf2", "apoptosis", "autophagy", "oxidative stress",
  "free radical", "ros", "nitric oxide", "no synthase",
  "serotonin reuptake", "monoamine oxidase", "acetylcholinesterase",
  "hmg-coa", "ppar", "amp kinase", "ampk",
];

function extractPharmacologyWithSources(articles: RawArticle[]) {
  const actions: {
    name: string;
    pmids: string[];
    mechanisms: { name: string; pmids: string[] }[];
  }[] = [];

  for (const action of PHARMACOLOGICAL_ACTIONS) {
    const safeAction = action.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const actionRegex = new RegExp(`\\b${safeAction}\\b`, "i");
    const matchedActionArticles = articles.filter(a =>
      actionRegex.test(a.title + " " + a.abstract)
    );

    if (matchedActionArticles.length > 0) {
      const relatedMechanisms: { name: string; pmids: string[] }[] = [];

      for (const mech of MECHANISM_KEYWORDS) {
        const safeMech = mech.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
        const mechRegex = new RegExp(`\\b${safeMech}\\b`, "i");
        const mechMatches = matchedActionArticles.filter(a =>
          mechRegex.test(a.title + " " + a.abstract)
        );

        if (mechMatches.length > 0) {
          relatedMechanisms.push({
            name: mech,
            pmids: mechMatches.map(a => a.pmid),
          });
        }
      }

      actions.push({
        name: action,
        pmids: matchedActionArticles.slice(0, 3).map(a => a.pmid),
        mechanisms: relatedMechanisms,
      });
    }
  }

  return { actions };
}

// ─── Drug-herb interaction search ─────────────────────────────────────────────

async function handleInteractionSearch(
  drugClean: string,
  herbClean: string,
  supabase: ReturnType<typeof createClient>
): Promise<Response> {
  const cacheKey = buildCacheKey(drugClean, herbClean);

  const { data: cached } = await supabase
    .from("cached_results")
    .select("results, sources_used, fda_data, total, top_citation_count, expires_at")
    .eq("cache_key", cacheKey)
    .maybeSingle();

  if (cached && cached.expires_at && new Date(cached.expires_at) > new Date()) {
    const cachedResults = cached.results as StudyResult[];
    const response: SearchResponse = {
      results: cachedResults,
      total: cached.total,
      sourcesUsed: cached.sources_used,
      fdaData: cached.fda_data as FdaDrugData | null,
      topCitationCount: cached.top_citation_count,
      fromCache: true,
      evidenceConsistency: detectEvidenceConsistency(cachedResults),
    };
    return new Response(JSON.stringify(response), {
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  }

  const sourcesUsed: string[] = [];

  const herbTerms = expandHerb(herbClean);
  const herbQuery = herbTerms.map((t) => `"${t}"[Title/Abstract]`).join(" OR ");