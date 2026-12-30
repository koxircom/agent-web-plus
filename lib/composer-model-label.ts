// Display only. Keep the provider/model ID intact for requests and selection.
export function composerModelLabel(name: string): string {
  let label = name.trim();
  // Codex shared Pi models append the provider id: "Model (x0.00) · workbuddy2api".
  // The provider stays visible in the model picker list; the composer trigger
  // only needs the model label so it does not get truncated to "· ...".
  label = label.replace(/\s+·\s+[^·]+$/, "").trim();
  // Strip parenthetical metadata such as (付费), (x0.00), （国内版 x0.00）, (High),
  // including tags that sit before the provider suffix in Codex shared names.
  while (true) {
    const next = label.replace(/\s*[（(][^）)]*[）)]\s*/g, " ").replace(/\s+/g, " ").trim();
    if (!next || next === label) break;
    label = next;
  }
  label = label.replace(/[\s_-]+(?:minimal|low|medium|high|xhigh|max)$/i, "").trim();
  // A restored session can supply its ID before the catalog's friendly name.
  const gemini = /^gemini-(\d+(?:\.\d+)*)(-flash|-pro)$/i.exec(label);
  return gemini ? `Gemini ${gemini[1]} ${gemini[2].slice(1).toLowerCase() === "flash" ? "Flash" : "Pro"}` : label;
}
