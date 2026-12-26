# IWAC collection biases and limitations

What to disclose, and why a count can mislead. The figures below were measured in December 2026; `get_collection_stats`, `get_country_comparison` and `get_newspaper_stats` return the current ones.

## 1. Full text is missing unevenly

The public dataset carries the text of an item only where the source itself is public on islam.zmo.de: 45% of the articles, 89% of the periodical issues, 25 of the 28 documents and 89 of the 1,805 recordings. The gap follows the newspaper, and so the country and the period:

| Articles with text | |
|---|---|
| By country | Togo 84%, Côte d'Ivoire 66%, Benin 53%, Burkina Faso 31%, Niger 0% |
| By decade | 1960s 100%, 1970s 60%, 1980s 61%, 1990s 77%, 2000s 95%, 2010s 48%, 2020s 3% |

Two causes explain most of it. Since 2015 half of the articles come from Burkinabè news sites and agencies (AIB, Faso Actu, LeFaso.net, ActuBurkina and others) whose text is not public. Before 1991 the missing text is *Fraternité Matin*'s, which leaves Côte d'Ivoire with 12% for that period. Among periodicals only *Islam Hebdo* (Benin, 2020–2023) has none.

- **A keyword reaches every item's title, tags and AI abstracts, but its text only where the text is public.** So a keyword trend falls after 2015 whatever the press wrote, and a keyword comparison favours Togo. Compare by subject tag, or count only readable items with `normalize_by="searchable"`.
- **An item without text can still be cited**, on the strength of its metadata and AI abstract, provided the reader is told so. `has_fulltext` on each row says which is which.
- **Semantic search is not affected**: its vectors were computed from the full text of nearly every article.

## 2. Francophone lens

Nearly all the text is in French (99.7% of articles). This reflects the perspective of **Western-educated Muslims** who followed French-speaking, secular or Christian school curricula. The collection offers less direct access to *Arabisants*, prominent Muslim leaders trained in madrasas and major Islamic universities who use Arabic or national languages (Moore, Dioula, Fulfulde, Hausa) to reach audiences that do not speak French.

- **Overrepresented:** Western-educated Muslim perspectives, state-affiliated media, mainstream press framing.
- **Underrepresented:** Arabic-language Islamic scholarship, Hausa-language media (especially Nigerian), vernacular religious discourse, and community publications not mediated through French.
- **Partial mitigation:** the French-language press regularly gives voice to Arabic-speaking leaders through interviews, reported speech and coverage of their activities. The recordings carry some Hausa and Arabic (about 45 items) and a little Mooré (10), but they too are 97% French: they widen the *medium* far more than the *language*.
- **Implication:** questions about Islamic intellectual life, internal community debates or non-francophone Muslim communities require acknowledging that IWAC captures primarily the French-language public sphere.

## 3. Uneven geography

| Country | Articles | Outlets | Period | Coverage |
|---|---|---|---|---|
| Burkina Faso | 8,045 | 19 | 1961–2026 | Deep, but 69% of it dates from 2016 on |
| Côte d'Ivoire | 3,993 | 20 | 1970–2024 | Deep to 2020; 28 articles after |
| Benin | 2,003 | 15 | 1970–2025 | Moderate |
| Togo | 1,613 | 9 | 1963–2024 | Moderate |
| Niger | 1,061 | 1 | 2018–2024 | A single state daily, *Le Sahel*, without public text |
| Nigeria | 0 | 0 | | No press: 45 recordings and 136 references |

Any comparison that involves Niger must say that it rests on one state newspaper over seven recent years, and any that involves Nigeria that there is no press at all. Patterns may reflect that window and not a genuine difference. The countries also peak at different dates, so compare them within one period, as shares.

## 4. Uneven chronology

- Coverage begins in the 1960s, stays sparse until the 1990s, and is densest after 2015.
- Many newspapers appear only for part of their life (they closed, or only some years were collected).
- **What the press chose to report changed.** Before the late 1980s mainstream coverage of Islam was narrow: major celebrations (Eid al-Adha, Eid al-Fitr), the pilgrimage to Mecca, mosque inaugurations, the passing of religious leaders. From the late 1980s political liberalisation and the growth of Islamic associations prompted much broader coverage of community activities, internal debates, leadership and Muslim public presence. A rise after 1990 may partly reflect this broadening, which coincides with the end of the one-party press monopoly (section 7).
- **Implication:** an apparent trend can come from collecting, from the press's interests, or from reality. Report shares of the holdings, and say which outlets carry the trend.

## 5. AI sentiment

Six models read the corpus with the same French prompt: `claude-haiku-5-5` (the default, and the only one behind the labels on search rows, the filters of `search_by_sentiment` and `get_country_comparison`), `gpt-5-6-luna`, `mistral-small-2603`, `deepseek-v4-flash-0731`, `gemma-4-31b-it` and `qwen3-8-27b`. The labels describe how an article treats **Islam and Muslims**: polarity (tone), centrality (how central the subject is) and subjectivity (how objective the treatment). They are interpretations, never ground truth.

**Before using a figure**

- **Name the model.** Answers give its exact id as `sentiment_model`. Generation-1 models (`gemini-3-flash-preview`, `gpt-5-mini`, `ministral-14b-2512`) are refused: a figure of theirs in an older draft is not comparable with these. `gemini` is refused too, because the Google model on this panel is Gemma, a different line.
- **Ask how far the panel agrees**, with `model="all"` and the same filters. Over the whole corpus all six give the same polarity for 30% of the articles they all read (3,632 of 12,098). Unanimity falls as models are added, so an older figure of 32%, 36% or 43% predates a member of the panel. Where the models split, the split is itself worth reporting, and one model's figure is not.
- **Read `coverage`.** The models did not read the same articles. Haiku read 16,617; four read 12,298; Qwen 12,098, and the 200 it skipped concentrate on articles peripheral to Islam. The 4,366 articles added since then have Haiku's vote alone: one reading, with no consensus. Compare shares, not counts, across models.
- **Compare a topic with its baseline:** the same call without the subject, for the same country and period.

**The panel's majority** is `model="consensus"`. Attribute it to *the panel*, never to a seventh model. It needs more than half of the votes cast, and at least two, so an empty value means that no majority formed (1,835 articles for polarity, 1,303 for centrality) or that fewer than two models gave a label. `coverage` counts the two apart, as `polarity_no_majority` and `polarity_under_two_votes`: only the first is a disagreement. `search_by_sentiment(disputed="polarite")` lists the contested articles. For subjectivity it holds a median rank, which can fall between two labels: never turn it back into a label or a percentage. Its total cannot be reconciled with `agreement`, which counts only articles all six read.

**Known weaknesses**

- **Subjectivity is much the weakest scale.** Pairwise κ runs from 0.16 to 0.52, against 0.44 to 0.74 for centrality, and one model repeated its own answer only 47% of the time. Quote it with that caveat or not at all. It is a label, not a number; `mean_rank` is a position on a five-point scale.
- **An empty subjectivity label usually means the model found no Islam in the article** (`Non abordé`), so it is an abstention, not a disagreement about objectivity.
- **None of the models was trained mainly on French, still less on the French of West African newsrooms**, and all may misread its conventions.
- **Neutral or positive?** Descriptive coverage of a festival may be read either way: Mistral finds 33% of the articles `Neutre`, Gemma 59%, and Mistral uses `Très positif` five times as often as Luna. On centrality too Mistral stands apart (κ 0.44 to 0.54 with the others, who reach 0.67 to 0.74 among themselves).
- **A new run would not reproduce the stored labels.** They are single readings.

## 6. Mainstream press and Islamic press

| | Mainstream press | Islamic press |
|---|---|---|
| Examples | Sidwaya, Fraternité Matin, Le Pays | An-Nasr Vendredi, Islam Info, La Preuve |
| Perspective | External observer of Muslim communities | Internal community voice |
| Framing | Often event-driven (festivals, conflicts) | Doctrinal, pedagogical, organisational |
| Coverage | Broader but shallower on Islamic affairs | Narrower but deeper on community life |

Keep the two apart: they sit in different subsets (`articles`, `publications`), and only articles carry sentiment labels.

Islamic periodicals are stored as whole issues. Find the right one by series (`list_periodicals`), tag (87% of issues) or table of contents (79%), then read inside it with `get_publication_fulltext(keyword=…)`. Two large series have a gap: *An-Nasr Vendredi* (318 issues) has no tables of contents, so semantic search never finds it; *Islam Hebdo* (122) has neither public text nor, for the most part, tags.

## 7. Editorial and political bias

### The one-party era: a state press (before about 1991)

Until the early 1990s the countries in the collection were one-party states or military regimes in which the main newspapers were state or ruling-party organs. Only 8% of the articles (1,318) predate 1991, and nearly all of them come from official outlets: Fraternité Matin, Fraternité Hebdo and Ivoire Dimanche under PDCI rule in Côte d'Ivoire; Togo-Presse and La Nouvelle Marche under Togo's single-party regime; Daho-Express and then Ehuzu under Dahomey/Benin's successive regimes; Sidwaya and Carrefour africain in Burkina Faso. The private L'Observateur (Burkina Faso, 1979–1984, 61 articles) is the main exception.

- **Pre-1991 coverage of Islam is the official voice.** Expect protocol reporting: state-sanctioned celebrations, government-organised hajj delegations, officially recognised Muslim associations, and religious policy as the regime framed it. Muslim currents outside state recognition are largely invisible in this period.
- **About 1990–91 the press system itself breaks.** National conferences (Benin 1990, Togo and Niger 1991), the return to multiparty politics in Côte d'Ivoire (1990) and relative liberalisation in Burkina Faso produced an independent, and often partisan, private press. A time series crossing 1990 compares two press systems, not just two periods.
- **Same paper, new name.** State organs were renamed across regimes and appear under several `newspaper` values: Ehuzu became La Nation (1990); Togo-Presse was La Nouvelle Marche during the 1980s; L'Observateur was relaunched as L'Observateur Paalga. Search all the names of an outlet.
- **Niger never leaves the state-press frame in IWAC:** its only outlet, Le Sahel (from 2018), is the state daily.

### State-aligned and opposition framing (after about 1991)

Mainstream newspapers are not neutral observers. Pro-government outlets grant privileged visibility to Muslim groups and leaders close to political power, while marginalising movements and individuals suspected of opposition sympathies. Opposition papers may do the reverse. This affects who appears, how they are framed, and what is left out.

**Example:** in Burkina Faso, young Francophone "Muslim intellectuals" eclipsed traditional community spokespersons in press coverage during the transition that followed the fall of President Blaise Compaoré in October 2014. The press reveals who gains media visibility, and who is marginalised.

When analysing how a person, organisation or movement appears, consider which newspaper is reporting and its political orientation, and filter by `newspaper` to compare outlets.

## 8. What search can and cannot find

- **The index is curated, not extracted.** Its 7,397 records cover the persons, organisations, places, events and subjects that curators linked to items. A person may be named in many articles and have no record. `frequency` counts the items linked, not the times a name is printed.
- **A keyword match is not an attestation.** Articles and documents carry two AI abstracts, French and English, and keywords search both, along with the tags. `pilgrimage` therefore finds French articles that never use the word. Read the text before saying that the press used a term, and do not count abstracts as evidence of wording.
- **Spelling matters**, although accents and case do not. OCR errors hide some matches.
- **Keyword counts changed twice.** Since server 5.0.0 every word must occur, where older versions wanted one exact string; since `analysis_version` `iwac-research-v4` keywords also match tags and tags match under their other names. Do not set a count from an older session beside a new one.
- **Reprints count more than once.** Agencies are widely republished: check with `get_similar_items` before reading several reports as several witnesses.

## Disclosure template

Adapt this paragraph, and keep only what bears on the question:

> This analysis draws on the Islam West Africa Collection (IWAC), a curated digital collection on Muslim public life in francophone West Africa ([N] items consulted). Its limits matter here: (1) the sources are almost all in French and give more room to the mainstream press and to Western-educated Muslim voices; (2) coverage is uneven, with Burkina Faso and Côte d'Ivoire dominating, one state newspaper for Niger and no press for Nigeria; (3) the full text of many articles, above all since 2015, is not public, so keyword counts are minimums; (4) before 1991 the press was almost entirely state or single-party and reflects official framings of Islam; (5) AI sentiment labels are interpretations by [model], on which six models agree fully for under a third of the articles. The absence of evidence in this collection is not evidence of absence.
