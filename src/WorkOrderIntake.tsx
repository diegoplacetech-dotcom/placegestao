import { PointerEvent, useEffect, useRef, useState } from "react";

export type IntakeFace = "front" | "back" | "left" | "right" | "top" | "bottom";
export const intakeFaces: Array<[IntakeFace, string, string]> = [
  ["front", "Frente", "Tela voltada para a câmera"],
  ["back", "Traseira", "Parte de trás voltada para a câmera"],
  ["left", "Lateral esquerda", "Fotografe a borda esquerda"],
  ["right", "Lateral direita", "Fotografe a borda direita"],
  ["top", "Parte superior", "Fotografe a borda de cima"],
  ["bottom", "Parte inferior", "Fotografe a borda de baixo"],
];

export function PatternInput({ value, onChange, readOnly = false }: {
  value: string;
  onChange?: (value: string) => void;
  readOnly?: boolean;
}) {
  const drawing = useRef(false);
  const current = useRef(value);
  useEffect(() => { current.current = value; }, [value]);

  function addPoint(point: number) {
    const old = current.current;
    if (old.includes(String(point))) return;
    let next = old;
    if (old) {
      const previous = Number(old[old.length - 1]) - 1;
      const target = point - 1;
      const row = Math.floor(previous / 3) + Math.floor(target / 3);
      const col = previous % 3 + target % 3;
      if (row % 2 === 0 && col % 2 === 0) {
        const middle = String((row / 2) * 3 + col / 2 + 1);
        if (middle !== String(point) && !next.includes(middle)) next += middle;
      }
    }
    current.current = next + point;
    onChange?.(current.current);
  }

  function pointAt(event: PointerEvent<HTMLDivElement>) {
    const rect = event.currentTarget.getBoundingClientRect();
    const x = (event.clientX - rect.left) / rect.width * 100;
    const y = (event.clientY - rect.top) / rect.height * 100;
    const col = Math.round((x - 20) / 30);
    const row = Math.round((y - 20) / 30);
    if (col >= 0 && col < 3 && row >= 0 && row < 3 &&
      Math.hypot(x - (20 + col * 30), y - (20 + row * 30)) < 14) addPoint(row * 3 + col + 1);
  }

  return <div>
    <div className="work-order-pattern" role="group" aria-label="Padrão de desbloqueio"
      onPointerDown={(event) => {
        if (readOnly || event.button !== 0) return;
        drawing.current = true;
        current.current = "";
        onChange?.("");
        event.currentTarget.setPointerCapture(event.pointerId);
        pointAt(event);
      }}
      onPointerMove={(event) => { if (drawing.current) pointAt(event); }}
      onPointerUp={() => { drawing.current = false; }}
      onPointerCancel={() => { drawing.current = false; }}>
      <svg viewBox="0 0 100 100" aria-hidden="true">
        <polyline points={value.split("").map((item) => {
          const index = Number(item) - 1;
          return `${20 + index % 3 * 30},${20 + Math.floor(index / 3) * 30}`;
        }).join(" ")} />
      </svg>
      {Array.from({ length: 9 }, (_, index) => <button key={index} type="button" disabled={readOnly}
        aria-label={`Ponto ${index + 1}${value.includes(String(index + 1)) ? ", selecionado" : ""}`}
        className={value.includes(String(index + 1)) ? "selected" : ""}
        style={{ left: `${20 + index % 3 * 30}%`, top: `${20 + Math.floor(index / 3) * 30}%` }}
        onClick={(event) => { if (event.detail === 0 && !readOnly) addPoint(index + 1); }} />)}
    </div>
    {!readOnly && <button className="button secondary" type="button" onClick={() => { current.current = ""; onChange?.(""); }}>Limpar desenho</button>}
  </div>;
}

function FacePhoto({ face, label, guide, file, onChange }: {
  face: IntakeFace; label: string; guide: string; file?: File;
  onChange: (file: File | undefined) => void;
}) {
  const [preview, setPreview] = useState("");
  useEffect(() => {
    if (!file) { setPreview(""); return; }
    const url = URL.createObjectURL(file);
    setPreview(url);
    return () => URL.revokeObjectURL(url);
  }, [file]);
  return <div className="work-order-intake-face">
    <div className={`work-order-face-illustration ${face}`} aria-hidden="true"><span /></div>
    <strong>{label}</strong><small>{guide}</small>
    {preview && <img src={preview} alt={`Foto selecionada: ${label}`} />}
    <label className="button secondary"> {file ? "Trocar foto" : "Adicionar foto"}
      <input type="file" accept="image/*" capture="environment" onChange={(event) => {
        onChange(event.target.files?.[0]);
        event.target.value = "";
      }} />
    </label>
    {file && <button className="text-button" type="button" onClick={() => onChange(undefined)}>Remover foto</button>}
  </div>;
}

export function IntakePhotos({ photos, onChange }: {
  photos: Partial<Record<IntakeFace, File>>;
  onChange: (face: IntakeFace, file: File | undefined) => void;
}) {
  return <div className="work-order-intake-faces">
    {intakeFaces.map(([face, label, guide]) => <FacePhoto key={face} face={face} label={label} guide={guide} file={photos[face]} onChange={(file) => onChange(face, file)} />)}
  </div>;
}
