/** Diz maskesi dışa aktarımı, kaynak/maske fiziksel geometrisi doğrulanana kadar kapalıdır. */
export default function KneeDicomExportNotice() {
  const reason = "Diz maskesi ve kaynak geometrisi doğrulanmadığı için SEG/RTSTRUCT indirme ve PACS gönderimi kapalıdır.";
  return (
    <div className="mt-2" data-testid="knee-export-blocked">
      <div className="flex flex-wrap gap-2">
        {[
          "🧩 SEG indir", "🗂️ RTSTRUCT indir", "☁ SEG → PACS", "☁ RTSTRUCT → PACS",
        ].map((label) => (
          <button key={label} type="button" disabled title={reason} className="cursor-not-allowed rounded border border-[var(--t25)] px-2 py-1 opacity-40">
            {label}
          </button>
        ))}
      </div>
      <p className="mt-1 text-[10.5px] text-[var(--ac-amber300)]/90">{reason}</p>
    </div>
  );
}
