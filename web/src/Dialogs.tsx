import { FileSpreadsheet, FileText, FileType, Files, Image, Images, type LucideIcon } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import * as act from "./actions";
import { Swatches } from "./Document";
import { toast } from "./kit/feedback";
import { Button, Field, Input, Modal, Tabs } from "./kit/ui";
import { activeTab, patch, state } from "./store";

const { run } = act;
const close = () => patch({ dialog: null });
const EXPORTS: [Parameters<typeof act.exportAs>[0], LucideIcon, string, string][] = [
  ["docx", FileType, "Word (.docx)", "Lo abre en Microsoft Word, que lo convierte con su diseño y tablas."],
  ["xlsx", FileSpreadsheet, "Excel (.xlsx)", "Cada página en una hoja, con las columnas separadas."],
  ["page-png", Image, "Imagen de esta página", "PNG en alta resolución (300 DPI)."],
  ["all-png", Images, "Imágenes de todas las páginas", "Un PNG por página, en una carpeta."],
  ["txt", FileText, "Texto (.txt)", "Todo el texto. En páginas escaneadas usa OCR."],
  ["pdf", Files, "Copia en PDF", "Un PDF nuevo con todos tus cambios."],
];
const INKS = ["#111318", "#1d4ed8", "#b91c1c"];
const FONTS = [["Segoe Script", "Manuscrita"], ["Brush Script MT", "Elegante"], ["Georgia", "Formal"]];

export function Dialogs() {
  const s = state, tab = activeTab(), m = tab?.metadata, u = s.update;
  const [password, setPassword] = useState(""), [text, setText] = useState(""), [busy, setBusy] = useState(false);
  useEffect(() => setPassword(""), [s.password]);
  useEffect(() => setText(s.prompt?.initial ?? ""), [s.prompt]);
  const answer = (value: string | null) => { const p = s.prompt; patch({ prompt: null }); p?.resolve(value); };
  const unlock = () => run(() => act.openPath(s.password!.path, password));
  const rows = tab && m ? [["Archivo", tab.title], ["Ubicación", tab.path || "Sin guardar"], ["Título", m.title], ["Autor", m.author], ["Asunto", m.subject], ["Creado con", m.producer], ["Versión PDF", m.pdf_version], ["Páginas", m.page_count], ["Cifrado", m.is_encrypted ? "Sí" : "No"]] : [];
  return (
    <>
      <Modal wide open={s.dialog === "export" && !!tab} onClose={close} title="Exportar"><div className="grid gap-2.5 sm:grid-cols-2">{EXPORTS.map(([kind, Icon, title, detail]) => <button key={kind} type="button" className="flex items-start gap-3 rounded-xl border p-3.5 text-left hover:border-line-strong hover:bg-raised" onClick={() => run(() => act.exportAs(kind))}><Icon className="mt-0.5 size-5 shrink-0 text-accent" /><span><span className="block text-[14px] font-medium">{title}</span><span className="mt-0.5 block text-[12.5px] leading-snug text-muted">{detail}</span></span></button>)}</div></Modal>
      <Modal open={s.dialog === "props" && !!tab} onClose={close} title="Propiedades"><dl className="grid grid-cols-[7rem_1fr] gap-y-2 text-[13.5px]">{rows.map(([k, v]) => <div key={k} className="contents"><dt className="text-muted">{k}</dt><dd className="selectable break-all">{v || "Sin datos"}</dd></div>)}</dl></Modal>
      <Modal open={!!s.password} onClose={() => patch({ password: null })} title="Este PDF tiene contraseña" footer={<><Button onClick={() => patch({ password: null })}>Cancelar</Button><Button variant="primary" disabled={!password} onClick={unlock}>Abrir</Button></>}>
        <Field label={`Contraseña de ${s.password?.path.split(/[\\/]/).pop()}`}><Input autoFocus type="password" value={password} onChange={e => setPassword(e.target.value)} onKeyDown={e => { if (e.key === "Enter" && password) unlock(); }} /></Field>{s.password?.error && <p role="alert" className="mt-2 text-[13px] text-bad">{s.password.error}</p>}
      </Modal>
      <Modal open={!!s.prompt} onClose={() => answer(null)} title={s.prompt?.title} footer={<><Button onClick={() => answer(null)}>Cancelar</Button><Button variant="primary" disabled={!text.trim()} onClick={() => answer(text)}>{s.prompt?.ok}</Button></>}><Field label={s.prompt?.label ?? ""}><Input autoFocus value={text} onChange={e => setText(e.target.value)} onKeyDown={e => { if (e.key === "Enter" && text.trim()) answer(text); }} /></Field></Modal>
      <Modal open={s.dialog === "update" && !!u} onClose={close} title={u?.has_update ? `LapiPDF ${u.latest_version} está disponible` : "LapiPDF está actualizado"} footer={u?.has_update && (u.installer_url || u.portable_url) ? <><Button onClick={close}>Más tarde</Button><Button variant="primary" busy={busy} onClick={() => run(async () => { setBusy(true); try { await act.installUpdate(); } finally { setBusy(false); } })}>Descargar e instalar</Button></> : undefined}>
        <p className="text-[13.5px] text-muted">Tenés la {u?.current_version}.</p>
        {u?.has_update && u.notes && <pre className="selectable mt-3 max-h-72 overflow-y-auto rounded-xl bg-rail p-4 font-sans text-[13px] leading-relaxed whitespace-pre-wrap">{u.notes.replace(/\*\*(.+?)\*\*/g, "$1").replace(/`([^`]+)`/g, "$1").replace(/^#{1,6}\s*/gm, "")}</pre>}
      </Modal>
      <Modal open={s.dialog === "sign"} onClose={close} title="Crear firma"><SignatureForm /></Modal>
    </>
  );
}

function SignatureForm() {
  const [mode, setMode] = useState<"draw" | "type" | "upload">("draw"), [ink, setInk] = useState(INKS[0]), [name, setName] = useState(""), [font, setFont] = useState(FONTS[0][0]), [image, setImage] = useState("");
  const canvas = useRef<HTMLCanvasElement>(null), drawn = useRef(false);
  const stroke = (e: React.PointerEvent, begin: boolean) => {
    const c = canvas.current!, g = c.getContext("2d")!, r = c.getBoundingClientRect();
    const x = ((e.clientX - r.left) / r.width) * c.width, y = ((e.clientY - r.top) / r.height) * c.height;
    if (begin) { c.setPointerCapture(e.pointerId); Object.assign(g, { strokeStyle: ink, lineWidth: 3.2, lineCap: "round", lineJoin: "round" }); g.beginPath(); g.moveTo(x, y); }
    else if (e.buttons & 1) { drawn.current = true; g.lineTo(x, y); g.stroke(); }
  };
  const clear = () => { canvas.current!.getContext("2d")!.clearRect(0, 0, 520, 170); drawn.current = false; };
  const save = () => {
    if (mode === "draw") return drawn.current ? act.saveSignature(canvas.current!.toDataURL("image/png")) : toast("Primero dibujá tu firma.", "err");
    if (mode === "upload") return image ? act.saveSignature(image) : toast("Primero elegí una imagen.", "err");
    if (!name.trim()) return toast("Primero escribí tu nombre.", "err");
    const c = document.createElement("canvas"); c.width = 520; c.height = 160;
    const g = c.getContext("2d")!;
    Object.assign(g, { fillStyle: ink, font: `italic 56px "${font}", cursive`, textAlign: "center", textBaseline: "middle" });
    g.fillText(name.trim(), 260, 80, 500);
    return act.saveSignature(c.toDataURL("image/png"));
  };
  const box = "grid h-42 w-full place-items-center overflow-hidden rounded-xl border border-line-strong bg-white";
  return (
    <div className="grid gap-4">
      <Tabs value={mode} onChange={setMode} options={[{ value: "draw", label: "Dibujar" }, { value: "type", label: "Escribir" }, { value: "upload", label: "Imagen" }]} />
      {mode === "draw" && <div className="relative"><canvas ref={canvas} width={520} height={170} aria-label="Dibujá tu firma acá" className={`${box} cursor-crosshair touch-none`} onPointerDown={e => stroke(e, true)} onPointerMove={e => stroke(e, false)} /><i className="pointer-events-none absolute inset-x-6 bottom-9 h-px bg-black/15" /></div>}
      {mode === "type" && <><Input autoFocus aria-label="Tu nombre" placeholder="Tu nombre" value={name} onChange={e => setName(e.target.value)} /><div className={box} style={{ color: ink, fontFamily: `"${font}", cursive` }}><span className="text-[42px] italic">{name || "Tu firma"}</span></div><Tabs value={font} onChange={setFont} options={FONTS.map(([value, label]) => ({ value, label }))} /></>}
      {mode === "upload" && <><input type="file" aria-label="Imagen de la firma" accept="image/png,image/jpeg" className="text-[13px] file:mr-3 file:h-9 file:rounded-lg file:border file:border-line-strong file:bg-raised file:px-3.5 file:text-fg" onChange={e => { const f = e.target.files?.[0]; if (!f) return; const reader = new FileReader(); reader.onload = () => setImage(String(reader.result)); reader.readAsDataURL(f); }} />{image && <div className={box}><img src={image} alt="Tu firma" className="max-h-36 max-w-full" /></div>}</>}
      <div className="flex items-center gap-3">{mode !== "upload" && <Swatches colors={INKS} value={ink} onPick={i => setInk(INKS[i])} />}{mode === "draw" && <Button size="sm" variant="ghost" onClick={clear}>Borrar</Button>}<Button variant="primary" className="ml-auto" onClick={() => run(save)}>Guardar y usar</Button></div>
    </div>
  );
}
