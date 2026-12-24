# Research domains: subject tags and French terms

The way into each theme. The tags are written as the collection stores them.

- **A tag is the surest selection.** Pass one as `subject`, or several as `exact: {"subject": ["Hadj", "Santé"]}` for the items that carry all of them. Any usual name works too (`Tabaski`, `Korité`, `Maouloud`, `pèlerinage`, `voile`, `sida`): the answer's `note` names the tag it stands for. `list_subjects` gives the full list, `get_cooccurrence` the tags that travel with a given one.
- **The other terms are for `keyword`.** They reach items that no tag singles out. Letters must match, accents and case need not: put spelling variants in `keyword_aliases`. A word also matches inside longer ones, so the singular finds the plural; an expression needs its quotation marks, or its words are matched anywhere in the item.
- **Broad tags need company.** `Paix`, `Prière`, `Sécurité`, `Éducation` and `Développement` each mark thousands of articles: combine them with a second tag, a country or dates.

| Theme | Tags | Further terms |
|---|---|---|
| Festivals and fasting | `Ramadan`, `Jeûne`, `Aïd el-Fitr` (Korité), `Aïd al-Adha (Tabaski)`, `Sacrifice`, `Mawlid` (Maouloud), `Nuit du Destin`, `Achoura` | "carême musulman", "fête du mouton", Mouloud, Maoulid, "croissant lunaire" |
| Pilgrimage | `Hadj`, `Oumra`, `Échec hadj 2006 bis` | pèlerin, Mecque, Médine, encadreur, "agences de voyages" |
| Worship and scripture | `Prière`, `Mosquée`, `Construction mosquée`, `Lieux de culte`, `Khutba`, `Zikr`, `Coran`, `Hadith`, `Sunnah`, `Inhumation` | prêche, muezzin, "prière du vendredi", "cimetière musulman" |
| Religious leaders | `Imamat`, `Autorité religieuse`, `Formation des imams et des prêcheurs`, `Rivalités et tensions imams`, `Marabout` | "grand imam", intronisation, "guide religieux", cheikh |
| Currents and doctrine | `Soufisme`, `Confréries`, `Tidjaniya`, `Hamallisme`, `Qadiriyya`, `Fayda`, `Ahmadiyya`, `Sunnisme`, `Chiisme`, `Wahhabisme`, `Salafisme`, `Réforme religieuse`, `Da'wa`, `Bid'a`, `Fiqh`, `Théologie` | confrérie, tariqa, wahhabite, sunnite, soufi |
| Islamic education | `Enseignement confessionnel islamique` (école coranique, médersa), `Éducation islamique`, `Écoles coraniques`, `Médersas`, `Universités islamiques`, `Alphabétisation` | franco-arabe, arabophone, medersa, madrasa, talibé |
| State, law and politics | `Laïcité`, `Relations État-religion`, `Liberté religieuse`, `Charia`, `Islamisme`, `Code des personnes et de la famille`, `Projet de loi interdiction prières espace public (2017)`, `Élections`, `Politique` | "neutralité de l'État", "lieux de prière", "jours fériés" |
| Security and violence | `Terrorisme`, `Djihadisme`, `Extrémisme`, `Extrémisme violent`, `Radicalisation`, `Intégrisme`, `Fondamentalisme islamique`, `Conflit religieux`, `Conflit intercommunautaire`, `Contre-terrorisme` | attentat, jihadiste, "Boko Haram", amalgame, stigmatisation |
| Interfaith relations | `Dialogue interreligieux`, `Relations interreligieuses`, `Cohabitation religieuse`, `Pluralisme religieux` (tolérance), `Christianisme`, `Catholiques`, `Religions endogènes` (vodun), `Œcuménisme`, `Conversion` | "tolérance religieuse", chrétien, vivre-ensemble |
| Women and family | `Femmes`, `Hijab` (voile), `Famille`, `Mariage`, `Mariage précoce`, `Polygamie`, `Excision`, `Planification familiale`, `Contraception`, `Genre` | "femme musulmane", "femmes musulmanes", divorce, "la dot" |
| Youth | `Jeunesse`, `Enfant`, `Colonie de vacances de l'AEEMB et du CERFI` | "jeunes musulmans", "jeunesse musulmane", "étudiants musulmans" |
| Charity, economy and finance | `Zakat`, `Charité`, `Solidarité`, `Orphelins`, `Mendicité`, `Pauvreté`, `Vie chère`, `Finance islamique`, `Banque islamique`, `Aide humanitaire`, `Commerce` | waqf, aumône, sukuk, forage, "ONG islamique" |
| Health | `Santé`, `Covid-19`, `VIH/Sida`, `Ebola` | vaccination, guérisseur |
| Media and culture | `Médias`, `Télévision`, `NTIC et islam`, `Prédication`, `Culture`, `Musique`, `Patrimoine islamique` | "radio islamique", "Al Bayane", "réseaux sociaux" |
| Peace and cohesion | `Paix`, `Cohésion sociale`, `Réconciliation`, `Médiation`, `Pardon`, `Division` | "appel à la paix", "vivre ensemble" |

## People, associations and places

They are tags as well, and carry the detail that themes hide. `search_index` gives the indexed name; the usual acronyms work directly as `subject`.

| Country | Associations and bodies |
|---|---|
| Burkina Faso | FAIB (federation), CMBF (Communauté musulmane), Mouvement Sunnite, AEEMB (pupils and students), CERFI |
| Côte d'Ivoire | COSIM (council of imams), CNI (Conseil National Islamique), CSI (Conseil Supérieur Islamique), AEEMCI (pupils and students) |
| Benin | UIB (Union Islamique du Bénin) |
| Togo | UMT (Union Musulmane du Togo) |
| International | OCI (Organisation of Islamic Cooperation), BID (Islamic Development Bank), AMA (Direct-Aid) |

Press reports often add a title (Cheikh, El Hadj, Imam, Dr) that the index leaves out: `search_index` looks past it and says so. For places use `exact: {"spatial": ["Bobo-Dioulasso"]}`.

## Following one outlet or period

- State organs were renamed across regimes. Search every name of an outlet when following it through time: Daho-Express, Ehuzu, then La Nation (Benin); Togo-Presse, La Nouvelle Marche, then Togo-Presse again; L'Observateur, then L'Observateur Paalga (Burkina Faso).
- Islamic periodicals carry the same tags as the press, so one tag compares the two: the same `subject` in `search_articles` and `search_publications`.
- Dates: articles take `YYYY-MM-DD` or `YYYY`; publications and references take years.
