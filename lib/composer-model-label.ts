// Display only. Keep the provider/model ID intact for requests and selection.
export function composerModelLabel(name: string): string {
  let label = name.trim();
  // Strip stacked trailing parenthetical metadata such as (付费), (x0.00), （国内版 x0.00）, (High).
  while (true) {
    const next = label.replace(/\s*[（(][^）)]*[）)]\s*$/, "").trim();
    if (!next || next === label) break;
    label = next;
  }
  label = label.replace(/[\s_-]+(?:minimal|low|medium|high|xhigh|max)$/i, "").trim();
  // A restored session can supply its ID before the catalog's friendly name.
  const gemini = /^gemini-(\d+(?:\.\d+)*)(-flash|-pro)$/i.exec(label);
  return gemini ? `Gemini ${gemini[1]} ${gemini[2].slice(1).toLowerCase() === "flash" ? "Flash" : "Pro"}` : label;
}
