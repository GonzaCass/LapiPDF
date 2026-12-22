import {
  Combine, DraftingCompass, Download, Droplet, EyeOff, FilePlus2, Hash, Highlighter, ImagePlus, Images, Info, LayoutGrid, MessageSquare, Pencil, PenLine, Printer, RefreshCw, Ruler, Search, Signature, Slash, Square, Stamp, SquarePen, type LucideIcon,
} from "lucide-react";
import * as act from "./actions";
import { patch, state, type Tool } from "./store";

type Item = { id: string; group: string; label: string; keywords: string; icon: LucideIcon; doc?: boolean; action: () => unknown };
const use = (tool: Tool) => () => act.setTool(tool);
const C = "Crear y convertir", E = "Editar y organizar", R = "Revisar", F = "Firmar", P = "Proteger y publicar", M = "Más";
export const GROUPS = [E, R, F, C, P, M];
/** Los id son los que quedan guardados como favoritos. */
export const TOOLS: Item[] = [
  { id: "edit-pdf", group: E, label: "Editar texto", keywords: "ocr fuente mover modificar", icon: PenLine, doc: true, action: use("edit") },
  { id: "organize-pages", group: E, label: "Organizar páginas", keywords: "ordenar arrastrar rotar duplicar extraer eliminar", icon: LayoutGrid, doc: true, action: () => { if (!state.organizeOpen) act.toggleOrganize(); } },
  { id: "insert-image", group: E, label: "Insertar imagen", keywords: "foto logo png jpg", icon: ImagePlus, doc: true, action: act.insertImage },
  { id: "watermark", group: E, label: "Marca de agua", keywords: "watermark confidencial borrador fondo", icon: Droplet, doc: true, action: act.watermark },
  { id: "page-numbers", group: E, label: "Numerar páginas", keywords: "numero pie encabezado", icon: Hash, doc: true, action: act.numberPages },
  { id: "comment-note", group: R, label: "Agregar nota", keywords: "comentario nota adhesiva anotacion", icon: MessageSquare, doc: true, action: () => { act.setTool("comment"); act.openSide("comments"); } },
  { id: "draw-pen", group: R, label: "Lápiz", keywords: "dibujar trazo mano alzada subrayar", icon: Pencil, doc: true, action: use("draw") },
  { id: "highlight", group: R, label: "Resaltar", keywords: "marcador amarillo destacar", icon: Highlighter, doc: true, action: use("highlight") },
  { id: "draw-line", group: R, label: "Línea recta", keywords: "flecha subrayado", icon: Slash, doc: true, action: use("line") },
  { id: "draw-rect", group: R, label: "Rectángulo", keywords: "recuadro cuadro caja forma", icon: Square, doc: true, action: use("rect") },
  { id: "stamp", group: R, label: "Sello", keywords: "estampar aprobado confidencial borrador revisado", icon: Stamp, doc: true, action: use("stamp") },
  { id: "physical-ruler", group: R, label: "Regla", keywords: "regla fisica subrayar recortes rotar", icon: Ruler, doc: true, action: act.toggleRuler },
  { id: "measure", group: R, label: "Medir distancia y ángulo", keywords: "mm cm pulgadas", icon: DraftingCompass, doc: true, action: use("measure") },
  { id: "fill-sign", group: F, label: "Firmar", keywords: "firma rellenar documento", icon: Signature, doc: true, action: use("sign") },
  { id: "new-signature", group: F, label: "Crear una firma", keywords: "nueva dibujar escribir subir", icon: SquarePen, action: () => patch({ dialog: "sign" }) },
  { id: "create-blank", group: C, label: "PDF en blanco (A4)", keywords: "nuevo crear vacio hoja", icon: FilePlus2, action: act.createBlank },
  { id: "images-to-pdf", group: C, label: "Imágenes a PDF", keywords: "convertir png jpg foto bmp", icon: Images, action: act.imagesToPdf },
  { id: "merge-files", group: C, label: "Unir archivos PDF", keywords: "combinar juntar anexar merge", icon: Combine, action: act.mergePdf },
  { id: "export-pdf", group: C, label: "Exportar", keywords: "docx word xlsx excel png imagen texto", icon: Download, doc: true, action: () => patch({ dialog: "export" }) },
  { id: "redact", group: P, label: "Censurar", keywords: "redactar ocultar borrar confidencial", icon: EyeOff, doc: true, action: use("redact") },
  { id: "doc-props", group: P, label: "Propiedades", keywords: "metadatos autor cifrado informacion", icon: Info, doc: true, action: () => patch({ dialog: "props" }) },
  { id: "print-doc", group: P, label: "Imprimir", keywords: "impresora papel", icon: Printer, doc: true, action: act.print },
  { id: "search-doc", group: M, label: "Buscar en el PDF", keywords: "encontrar texto palabras", icon: Search, doc: true, action: () => patch({ searchOpen: true }) },
  { id: "check-updates", group: M, label: "Buscar actualizaciones", keywords: "version github update", icon: RefreshCw, action: () => act.checkUpdates() },
];
