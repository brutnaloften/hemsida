/**
 * Condensed HD01SoU1 (bet 2025/26:SoU1) in the shape data.riksdagen.se/dokument/<id>.text
 * returns it: dokumentstatus XML whose <html> holds XML-escaped HTML, numeric entities for
 * soft hyphens and non-breaking spaces, text split into <span> runs. Passages are verbatim.
 */
export const HD01SOU1_TEXT = `<dokumentstatus><dokument>
 <dok_id>HD01SoU1</dok_id>
 <html>&lt;style&gt;&lt;!-- .x { margin:0 } --&gt;&lt;/style&gt;
&lt;p class="TOC1"&gt;&lt;a href="#t"&gt;&lt;span class="Hyperlink"&gt;Särskilda yttranden&lt;/span&gt;&lt;/a&gt;&lt;/p&gt;
&lt;h2&gt;&lt;span&gt;Utskottets överväganden&lt;/span&gt;&lt;/h2&gt;
&lt;p class="R5"&gt;&lt;span&gt;Anslaget 1:6 Bidrag till folkhälsa och sjukvård&lt;/span&gt;&lt;/p&gt;
&lt;p class="NormalIndent"&gt;&lt;span&gt;Anslaget tillförs 200&lt;/span&gt;&lt;span&gt;&amp;#xa0;&lt;/span&gt;&lt;span&gt;000&lt;/span&gt;&lt;span&gt;&amp;#xa0;&lt;/span&gt;&lt;span&gt;000 kronor 2026 för att skapa en jämlik person&lt;/span&gt;&lt;span&gt;&amp;#xad;&lt;/span&gt;&lt;span&gt;centrerad och tillgänglig vård för personer som har utsatts för sexuellt våld. Satsningen på kvinnors och flickors hälsa och mödravården fortsätter. För 2026 avsätts 1&lt;/span&gt;&lt;span&gt;&amp;#xa0;&lt;/span&gt;&lt;span&gt;000&lt;/span&gt;&lt;span&gt;&amp;#xa0;&lt;/span&gt;&lt;span&gt;000&lt;/span&gt;&lt;span&gt;&amp;#xa0;&lt;/span&gt;&lt;span&gt;000 kronor. &lt;/span&gt;&lt;/p&gt;
&lt;p class="R4"&gt;&lt;span&gt;Motionerna&lt;/span&gt;&lt;/p&gt;
&lt;p class="R4"&gt;&lt;span&gt;Miljöpartiet&lt;/span&gt;&lt;/p&gt;
&lt;p&gt;&lt;span&gt;Motionärerna anser att satsningen på kvinnors hälsa, mödrahälsovård och förlossningsvård bör förstärkas och avsätter 600&amp;#xa0;000&amp;#xa0;000 kronor till detta.&lt;/span&gt;&lt;/p&gt;
&lt;p class="Avsnittsrubrik"&gt;&lt;span&gt;Särskilda yttranden&lt;/span&gt;&lt;/p&gt;
&lt;p class="Mellanrum"&gt;&lt;span&gt; &lt;/span&gt;&lt;/p&gt;
&lt;p&gt;&lt;span&gt;1.&lt;/span&gt;&lt;/p&gt;
&lt;p class="Srskiltyttranderubrik"&gt;&lt;span&gt;Statens budget inom utgiftsområde 9, punkt 2 (S)&lt;/span&gt;&lt;/p&gt;
&lt;p&gt;&lt;span&gt;Vidare har regeringen valt att sänka den särskilda satsningen på mödravård, förlossningsvård och vård för sjukdomar som drabbar kvinnor.&lt;/span&gt;&lt;/p&gt;
&lt;p class="Bilagerubrik"&gt;&lt;span&gt;Bilaga 1&lt;/span&gt;&lt;/p&gt;
&lt;p&gt;&lt;span&gt;Förteckning över behandlade förslag&lt;/span&gt;&lt;/p&gt;
</html>
</dokument></dokumentstatus>`;

export const HC01SOU1_AMOUNT_PARAGRAPH =
  'För 2024 avsattes 1 600 000 000 kronor för förlossningsvård och kvinnors hälsa. För 2025 avsätts motsvarande belopp.';

/**
 * Verbatim paragraph from HA01UbU1 (bet. 2022/23:UbU1), "Utskottets ställningstagande" section,
 * committee speaker. Real-data regression fixture for hemsida-wzb2: `parseAmounts` once
 * attributed the 800 000 000 kronor figure to 2024 (the nearer year textually, belonging to the
 * PRECEDING amount's own clause) instead of 2025, its own clause's year.
 */
export const HA01UBU1_SPECIALLARARE_PARAGRAPH =
  'När det sedan gäller frågan om kvalitetsdialoger för att stärka kvaliteten i undervisningen ' +
  'stöder utskottet regeringens förslag om en effektivisering av arbetet med riktade insatser ' +
  'mot huvudmän, bl.a. genom en omprioritering från kvalitetsdialoger. I fråga om ' +
  'motionärernas förslag om att stärka kvaliteten i undervisningen och att man behöver satsa på ' +
  'speciallärare och specialpedagogiska insatser vill utskottet särskilt framhålla regeringens ' +
  'satsning på en ökad tillgång till speciallärare, specialpedagogiska insatser och särskilda ' +
  'undervisningsgrupper. Regeringen föreslår en ökning med 400 000 000 kronor för 2023 och ' +
  'beräknar ökningar med 700 000 000 kronor för 2024 och 800 000 000 kronor för 2025. Utskottet ' +
  'bedömer även att regeringens satsningar på att erbjuda lovskola till elever i lägre ' +
  'årskurser och för att stimulera kvaliteten i och tillkomsten av spetsklasser kommer att ' +
  'förbättra elevernas kunskapsinhämtning.';

/**
 * Verbatim paragraph from HA01SkU1 (bet. 2022/23:SkU1), "Säkerställa finansieringen av den
 * offentliga sektorn" section, speaker "Regeringen (refererad)". Real-data regression fixture
 * for hemsida-wzb2: the paragraph is long enough (>700 chars) that `findPassages`' displayed
 * excerpt is a window centred on the matched term, not the whole paragraph -- `parseAmounts` was
 * run over the full paragraph text regardless, so the reported "793 000 mn kr" (793 miljarder
 * kronor) figure came with a quote that did not contain that amount anywhere in it. The 793
 * miljarder kronor sentence sits well outside the window a short excerpt keeps around the
 * matched term "skatter"/"avgifter" near the start of this paragraph.
 */
export const HA01SKU1_UPPBORD_PARAGRAPH =
  'Av regeringens resultatredovisning framgår att totalt inbetalda skatter, tullar och ' +
  'avgifter och indrivna belopp har ökat. Skatteverket fastställer och redovisar den stora ' +
  'merparten av de skatter och avgifter som betalas i Sverige. Under 2021 ökade inbetalda ' +
  'skatter och avgifter till Skatteverket med 9,2 procent jämfört med 2020, vilket motsvarar ' +
  '191 miljarder kronor. Tullverket fastställer och tar ut tullar, skatter och avgifter i ' +
  'samband med import och i förekommande fall export. Det totala importvärdet ökade under 2021 ' +
  'med ca 36 procent jämfört med föregående år, vilket till stor del beror på att e-handeln ' +
  'ökade kraftigt till följd av pandemin, men även på grund av Storbritanniens utträde ur EU. ' +
  'Den inbetalda uppbörden för 2021 ökade också kraftigt, med ca 16 procent, jämfört med 2020. ' +
  'Det totala exportvärdet för 2021 var nästan 793 miljarder kronor, vilket även det är en ' +
  'ökning jämfört med 2020. Eftersom det inte tas ut någon tull på varor vid export påverkas ' +
  'inte uppbörden. En huvuduppgift för Kronofogdemyndigheten är att driva in skulder. Det ' +
  'indrivna beloppet har ökat med ca 30 procent de senaste tio åren. Under 2021 ökade det ' +
  'indrivna beloppet med 743 miljoner kronor jämfört med föregående år. Av det indrivna ' +
  'beloppet hänfördes 5,7 miljarder kronor till statliga fordringsägare och 6,9 miljarder ' +
  'kronor till enskilda. Det totala antalet gäldenärer med skulder registrerade i ' +
  'Kronofogdemyndighetens indrivningsdatabas har legat på strax under 500 000 de senaste tio ' +
  'åren.';

/** Condensed PDF-to-HTML SOU: ToC as a table with #page_N links, headings only as font classes. */
export const SOU_PDF_TOC = `<STYLE>.p1{}</STYLE>
<DIV id="page_1"><P class="p0 ft0">SOU 2025:1 Ett förslag</P></DIV>
<DIV id="page_2">
<P class="p2 ft2">Innehåll</P>
<TABLE>
<TR><TD><SPAN><A href="#page_3">&nbsp;</A></SPAN></TD><TD colspan=2><A href="#page_3">Sammanfattning ........ </A></TD><TD><A href="#page_3">3</A></TD></TR>
<TR><TD><A href="#page_4">1</A></TD><TD colspan=2><A href="#page_4">Författningsförslag ........ </A></TD><TD><A href="#page_4">4</A></TD></TR>
<TR><TD>&nbsp;</TD><TD><A href="#page_4">1.1</A></TD><TD><A href="#page_4">Förslag till lag ........ </A></TD><TD><A href="#page_4">4</A></TD></TR>
<TR><TD><A href="#page_5">2</A></TD><TD colspan=2><A href="#page_5">Utredningens uppdrag och</A></TD><TD>&nbsp;</TD></TR>
<TR><TD>&nbsp;</TD><TD>&nbsp;</TD><TD><A href="#page_5">arbete ........ </A></TD><TD><A href="#page_5">5</A></TD></TR>
<TR><TD><A href="#page_6">3</A></TD><TD colspan=2><A href="#page_6">Konsekvenser ........ </A></TD><TD><A href="#page_6">6</A></TD></TR>
<TR><TD>&nbsp;</TD><TD>&nbsp;</TD><TD><A href="#page_7">Bilaga 1 Direktiv ........ </A></TD><TD><A href="#page_7">7</A></TD></TR>
</TABLE>
</DIV>
<DIV id="page_3"><P class="p3 ft3">Sammanfattning</P><P class="p4 ft4">Utredningen föreslår en ny lag.</P></DIV>
<DIV id="page_4"><P class="p3 ft3">1 Författningsförslag</P><P class="p4 ft4">Härigenom föreskrivs följande.</P></DIV>
<DIV id="page_5"><P class="p4 ft4">Uppdraget beskrivs här.</P></DIV>
<DIV id="page_6"><P class="p3 ft3">3 Konsekvenser</P><P class="p4 ft4">Förslaget kostar 10 miljoner kronor.</P></DIV>
<DIV id="page_7"><P class="p4 ft4">Direktivets text.</P></DIV>`;

/**
 * Real ToC page (page_2) of prop. 2023/24:138 (dok_id HB03138), verbatim from
 * data.riksdagen.se/dokument/HB03138.text, with page_1 trimmed to its title line. Most
 * rows carry no `#page_N` link at all (hemsida-4pr); only rows 4 and 5 happen to link to
 * page_5. The page still qualifies as a ToC page via those links (6 `#page_N` occurrences,
 * at/above `TOC_PAGE_LINKS`), so `extractToc` must read the unlinked rows' trailing page
 * number as their target rather than skip them.
 */
export const HB03138_TOC = `<DIV id="page_1"><P class="p0 ft0">Regeringens proposition 2023/24:138</P></DIV>
<DIV id="page_2">


<P class="p11 ft8"><SPAN class="ft7">Prop. 2023/24:138 </SPAN>Innehållsförteckning</P>
<TABLE cellpadding=0 cellspacing=0 class="t1">
<TR>
	<TD class="tr3 td4"><P class="p3 ft3">1</P></TD>
	<TD colspan=2 class="tr3 td5"><P class="p12 ft3">Förslag till riksdagsbeslut .................................................................</P></TD>
	<TD class="tr3 td6"><P class="p13 ft3">3</P></TD>
</TR>
<TR>
	<TD class="tr4 td4"><P class="p3 ft3">2</P></TD>
	<TD colspan=2 class="tr4 td5"><P class="p12 ft9">Ärendet och dess beredning ..............................................................</P></TD>
	<TD class="tr4 td6"><P class="p13 ft3">4</P></TD>
</TR>
<TR>
	<TD class="tr5 td4"><P class="p3 ft3">3</P></TD>
	<TD colspan=2 class="tr5 td5"><P class="p12 ft3">Bakgrund...........................................................................................</P></TD>
	<TD class="tr5 td6"><P class="p13 ft3">4</P></TD>
</TR>
<TR>
	<TD class="tr5 td4"><P class="p3 ft3"><A href="#page_5">4</A></P></TD>
	<TD colspan=2 class="tr5 td5"><P class="p12 ft3"><A href="#page_5">Utvecklingen i Republiken Chile......................................................</A></P></TD>
	<TD class="tr5 td6"><P class="p13 ft3"><A href="#page_5">5</A></P></TD>
</TR>
<TR>
	<TD class="tr5 td4"><P class="p3 ft3"><A href="#page_5">5</A></P></TD>
	<TD colspan=2 class="tr5 td5"><P class="p12 ft3"><A href="#page_5">Sverige och Republiken Chile...........................................................</A></P></TD>
	<TD class="tr5 td6"><P class="p13 ft3"><A href="#page_5">5</A></P></TD>
</TR>
<TR>
	<TD class="tr5 td4"><P class="p3 ft3">6</P></TD>
	<TD colspan=2 class="tr5 td5"><P class="p12 ft3">Ramavtalets innehåll.........................................................................</P></TD>
	<TD class="tr5 td6"><P class="p13 ft3">6</P></TD>
</TR>
<TR>
	<TD class="tr5 td4"><P class="p3 ft3">7</P></TD>
	<TD colspan=2 class="tr5 td5"><P class="p12 ft3">Godkännande av avtalet....................................................................</P></TD>
	<TD class="tr5 td6"><P class="p13 ft3">8</P></TD>
</TR>
<TR>
	<TD class="tr6 td4"><P class="p3 ft3">8</P></TD>
	<TD colspan=2 class="tr6 td5"><P class="p12 ft3">Konsekvenser....................................................................................</P></TD>
	<TD class="tr6 td6"><P class="p13 ft3">9</P></TD>
</TR>
<TR>
	<TD class="tr7 td4"><P class="p3 ft2">&nbsp;</P></TD>
	<TD class="tr7 td7"><P class="p12 ft3">8.1</P></TD>
	<TD class="tr7 td8"><P class="p14 ft9">Konsekvenser för statens budget........................................</P></TD>
	<TD class="tr7 td6"><P class="p13 ft3">9</P></TD>
</TR>
<TR>
	<TD class="tr8 td4"><P class="p3 ft2">&nbsp;</P></TD>
	<TD class="tr8 td7"><P class="p12 ft3">8.2</P></TD>
	<TD class="tr8 td8"><P class="p14 ft3">Övriga konsekvenser ..........................................................</P></TD>
	<TD class="tr8 td6"><P class="p13 ft3">9</P></TD>
</TR>
<TR>
	<TD colspan=2 class="tr9 td9"><P class="p3 ft3">Bilaga</P></TD>
	<TD class="tr9 td8"><P class="p3 ft3">Avancerat ramavtal mellan Europeiska unionen och</P></TD>
	<TD class="tr9 td6"><P class="p3 ft2">&nbsp;</P></TD>
</TR>
<TR>
	<TD class="tr10 td4"><P class="p3 ft2">&nbsp;</P></TD>
	<TD class="tr10 td7"><P class="p3 ft2">&nbsp;</P></TD>
	<TD class="tr10 td8"><P class="p3 ft3">dess medlemsstater, å ena sidan, och Republiken Chile,</P></TD>
	<TD class="tr10 td6"><P class="p3 ft2">&nbsp;</P></TD>
</TR>
<TR>
	<TD class="tr8 td4"><P class="p3 ft2">&nbsp;</P></TD>
	<TD class="tr8 td7"><P class="p3 ft2">&nbsp;</P></TD>
	<TD class="tr8 td8"><P class="p3 ft3">å andra sidan ..........................................................................</P></TD>
	<TD class="tr8 td6"><P class="p13 ft3">10</P></TD>
</TR>
<TR>
	<TD colspan=3 class="tr4 td10"><P class="p3 ft3">Utdrag ur protokoll vid regeringssammanträde den 8 maj 2024.........</P></TD>
	<TD class="tr4 td6"><P class="p13 ft3">2168</P></TD>
</TR>
</TABLE>
<P class="p15 ft3">2</P>
</DIV>
<DIV id="page_2168"><P class="p3 ft3">Utdrag ur protokoll vid regeringssammanträde den 8 maj 2024.</P></DIV>`;

/** Condensed PDF-to-HTML document with no ToC links at all. */
export const SOU_PDF_NO_TOC = `<DIV id="page_1">
<P class="p1 ft1">Sammanfattning</P><P class="p2 ft2">Vi föreslår en ändring i lagen.</P>
<P class="p1 ft1">1 Inledning</P><P class="p2 ft2">Uppdraget gavs 2024.</P>
<P class="p1 ft1">2 Bakgrund</P><P class="p2 ft2">Tidigare utredningar visar följande.</P>
<P class="p2 ft2">3 miljoner kronor avsätts, vilket motsvarar ungefär en procent.</P>
<P class="p1 ft1">3 Förslag</P><P class="p2 ft2">Vi föreslår en höjning.</P>
</DIV>`;

/**
 * Verbatim excerpt of the real ToC page of a multi-volume SOU (hemsida-4pr review round 2,
 * modelled on HAB370d2 and HCB398d2): "Referenser" and "Bilaga 1/2" are linked to their real
 * page_N divs (303, 347, 367), but their printed numbers (975, 1019, 1039) continue a running
 * page count from an earlier volume of the same SOU and do not match those targets at all.
 * "17.8"/"17.9"/"17.10" are real sub-entries (skipped, as always). "Särskilda yttranden",
 * "Bilagor", "Bilaga 3/4/5" and "Attention" (the English name of an actual appended report)
 * have no #page_N link and must not be guessed from their own printed numbers once the
 * mismatch above is seen, since those numbers belong to the wrong volume. Trailing
 * `page_1100`/`page_2000` divs (not part of the real ToC page) are appended so the
 * out-of-range check does not, by itself, already reject every unlinked row here (the
 * fixture's only real `<DIV id="page_N">` elements were otherwise page_1 and page_2): the
 * cross-check above must be the thing doing the rejecting, not an incidental low max page.
 */
export const MULTI_VOLUME_SOU_TOC = `<DIV id="page_1"><P class="p0 ft0">SOU 2022:70, del 2</P></DIV>
<DIV id="page_2">
<TABLE cellpadding=0 cellspacing=0 class="t42">
<TR>
	<TD colspan=2 class="tr10 td61"><P class="p54 ft12"><A href="#page_273">17.8 Förslaget till förordning om ändring i</A></P></TD>
	<TD class="tr10 td62"><P class="p9 ft14">&nbsp;</P></TD>
</TR>
<TR>
	<TD colspan=2 class="tr12 td61"><P class="p55 ft10"><A href="#page_273">förundersökningskungörelsen (1947:948)..........................</A></P></TD>
	<TD class="tr12 td62"><P class="p13 ft12"><A href="#page_273">946</A></P></TD>
</TR>
<TR>
	<TD colspan=2 class="tr13 td61"><P class="p54 ft12"><A href="#page_278">17.9 Förslaget till förordning om ändring i förordningen</A></P></TD>
	<TD class="tr13 td62"><P class="p9 ft14">&nbsp;</P></TD>
</TR>
<TR>
	<TD colspan=2 class="tr6 td61"><P class="p55 ft10"><A href="#page_278">(2015:743) med instruktion för Åklagarmyndigheten.......</A></P></TD>
	<TD class="tr6 td62"><P class="p13 ft12"><A href="#page_278">950</A></P></TD>
</TR>
<TR>
	<TD colspan=2 class="tr4 td61"><P class="p54 ft12"><A href="#page_279">17.10 Förslaget till förordning om ändring i förordningen</A></P></TD>
	<TD class="tr4 td62"><P class="p9 ft14">&nbsp;</P></TD>
</TR>
<TR>
	<TD colspan=2 class="tr6 td61"><P class="p55 ft12"><A href="#page_279">(2021:995) om länsstyrelsernas regionala arbete mot</A></P></TD>
	<TD class="tr6 td62"><P class="p9 ft14">&nbsp;</P></TD>
</TR>
<TR>
	<TD colspan=2 class="tr6 td61"><P class="p55 ft4"><A href="#page_279">mäns våld mot kvinnor.........................................................</A></P></TD>
	<TD class="tr6 td62"><P class="p13 ft12"><A href="#page_279">951</A></P></TD>
</TR>
<TR>
	<TD colspan=2 class="tr2 td61"><P class="p54 ft9">Särskilda yttranden ..........................................................</P></TD>
	<TD class="tr2 td62"><P class="p13 ft9">953</P></TD>
</TR>
<TR>
	<TD colspan=2 class="tr1 td61"><P class="p54 ft9"><A href="#page_303">Referenser.......................................................................</A></P></TD>
	<TD class="tr1 td62"><P class="p13 ft9"><A href="#page_303">975</A></P></TD>
</TR>
<TR>
	<TD class="tr1 td59"><P class="p54 ft9">Bilagor</P></TD>
	<TD class="tr1 td63"><P class="p9 ft14">&nbsp;</P></TD>
	<TD class="tr1 td62"><P class="p9 ft14">&nbsp;</P></TD>
</TR>
<TR>
	<TD class="tr7 td59"><P class="p54 ft12">Bilaga 1</P></TD>
	<TD class="tr7 td63"><P class="p9 ft4"><A href="#page_347">Kommittédirektiv 2021:29...............................................</A></P></TD>
	<TD class="tr7 td62"><P class="p10 ft10"><A href="#page_347">1019</A></P></TD>
</TR>
<TR>
	<TD class="tr7 td59"><P class="p54 ft12">Bilaga 2</P></TD>
	<TD class="tr7 td63"><P class="p9 ft4"><A href="#page_367">Kommittédirektiv 2022:17...............................................</A></P></TD>
	<TD class="tr7 td62"><P class="p10 ft10"><A href="#page_367">1039</A></P></TD>
</TR>
<TR>
	<TD class="tr7 td59"><P class="p54 ft12">Bilaga 3</P></TD>
	<TD class="tr7 td63"><P class="p9 ft4">Rapport om barns röster från Bris ..................................</P></TD>
	<TD class="tr7 td62"><P class="p10 ft10">1041</P></TD>
</TR>
<TR>
	<TD class="tr7 td59"><P class="p54 ft12">Bilaga 4</P></TD>
	<TD class="tr7 td63"><P class="p9 ft12">Rapport om barns röster från Riksförbundet</P></TD>
	<TD class="tr7 td62"><P class="p9 ft14">&nbsp;</P></TD>
</TR>
<TR>
	<TD class="tr3 td59"><P class="p9 ft14">&nbsp;</P></TD>
	<TD class="tr3 td63"><P class="p9 ft4">Attention ...........................................................................</P></TD>
	<TD class="tr3 td62"><P class="p10 ft10">1063</P></TD>
</TR>
<TR>
	<TD class="tr7 td59"><P class="p54 ft12">Bilaga 5</P></TD>
	<TD class="tr7 td63"><P class="p9 ft4">Rapport om barns röster från Ecpat ...............................</P></TD>
	<TD class="tr7 td62"><P class="p10 ft10">1077</P></TD>
</TR>
</TABLE></DIV>
<DIV id="page_1100"></DIV>
<DIV id="page_2000"></DIV>`;

/**
 * Real reactor data table from HAB419 (an IAEA country report embedded as a prop annex),
 * condensed to two rows. Its page (12 in the real document) has 5 ordinary cross-reference
 * #page_N links in its body text, enough to make tocSpans mistake it for the start of a ToC
 * run; the table rows then end in short numbers ("... BWR Forsmarks 1971 1980") just like a
 * real unlinked ToC row. Before hemsida-4pr review round 2 added the dot-leader check, these
 * were read as bogus ToC entries ("Forsmark 1 2928 984 BWR Forsmarks" at page 1980).
 * Trailing `page_1100`/`page_2000` divs are appended so the out-of-range check does not,
 * by itself, already reject the table's trailing numbers (1980, 1981) regardless of the
 * dot-leader check below: the fixture's only real `<DIV id="page_N">` elements were
 * otherwise page_1 and page_2.
 */
export const REACTOR_TABLE_FALSE_TOC = `<DIV id="page_1"><P>title</P></DIV>
<DIV id="page_2">
<P><A href="#page_14">ref1</A> <A href="#page_14">ref2</A> <A href="#page_14">ref3</A> <A href="#page_66">ref4</A> <A href="#page_66">ref5</A></P>
<P class="p15"><SPAN>Table 1: </SPAN>Main data for nuclear power installations in Sweden.</P>
<TABLE><TR>
	<TD></TD>
	<TD><P>Forsmark 1</P></TD>
	<TD><P>2928</P></TD>
	<TD><P>984</P></TD>
	<TD><P>BWR</P></TD>
	<TD><P>Forsmarks</P></TD>
	<TD><P>1971</P></TD>
	<TD><P>1980</P></TD>
</TR>
<TR>
	<TD></TD>
	<TD><P>Forsmark 2</P></TD>
	<TD><P>3253</P></TD>
	<TD><P>1120</P></TD>
	<TD><P>BWR</P></TD>
	<TD><P>Kraftgrupp AB</P></TD>
	<TD><P>1975</P></TD>
	<TD><P>1981</P></TD>
</TR>
</TABLE>
</DIV>
<DIV id="page_1100"></DIV>
<DIV id="page_2000"></DIV>`;

/**
 * Minimal ToC isolating the out-of-range check alone (hemsida-4pr review round 3): five
 * linked rows (consistent targets, so the cross-check's allowUnlinked stays true) plus one
 * unlinked row with real dot leaders and a trailing printed number (500) far past the
 * document's only real page ("page_3"). Only the out-of-range check rejects this row; the
 * cross-check and dot-leader check both pass it.
 */
export const OUT_OF_RANGE_TOC = `<DIV id="page_1">
<TABLE>
<TR><TD><A href="#page_3">1 Inledning</A></TD></TR>
<TR><TD><A href="#page_3">2 Bakgrund</A></TD></TR>
<TR><TD><A href="#page_3">3 Metod</A></TD></TR>
<TR><TD><A href="#page_3">4 Syfte</A></TD></TR>
<TR><TD><A href="#page_3">5 Nulägesbeskrivning</A></TD></TR>
<TR><TD>6 Avslutning ....................................................</TD><TD>500</TD></TR>
</TABLE>
</DIV>
<DIV id="page_3"></DIV>`;

/** Linked rows whose printed numbers are all two below their real `page_N` (a cover the printed
 * numbering skips), plus unlinked rows with dot leaders (hemsida-40ht). `lastPage` is the text of
 * the page the last unlinked row points to once shifted. */
export const offsetToc = (
  printed: [number, number, number],
  lastPage = '5 Avslutning',
) => `<DIV id="page_1">
<TABLE>
<TR><TD><A href="#page_3">1 Inledning ........</A></TD><TD><A href="#page_3">${printed[0]}</A></TD></TR>
<TR><TD><A href="#page_5">2 Bakgrund ........</A></TD><TD><A href="#page_5">${printed[1]}</A></TD></TR>
<TR><TD><A href="#page_7">3 Metod ........</A></TD><TD><A href="#page_7">${printed[2]}</A></TD></TR>
<TR><TD>4 Syfte ....................................................</TD><TD>7</TD></TR>
<TR><TD>5 Avslutning ....................................................</TD><TD>9</TD></TR>
</TABLE>
</DIV>
<DIV id="page_3"><P>1 Inledning</P></DIV><DIV id="page_5"><P>2 Bakgrund</P></DIV>
<DIV id="page_7"><P>3 Metod</P></DIV><DIV id="page_9"><P>4 Syfte</P></DIV>
<DIV id="page_11"><P>${lastPage}</P></DIV>`;
