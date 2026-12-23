import { Check, Volume2 } from "lucide-react";
import { PERSONA_IDS, PERSONAS, type PersonaId } from "../contract";
import { updateCommandPreferences, useCommandPreferences } from "../preferences";
import { getVoice, useVoice } from "./voice-store";

const arc = (radius: number, from: number, to: number) => {
  const point = (degrees: number) => {
    const angle = ((degrees - 90) * Math.PI) / 180;
    return `${(32 + radius * Math.cos(angle)).toFixed(2)} ${(32 + radius * Math.sin(angle)).toFixed(2)}`;
  };
  return `M${point(from)}A${radius} ${radius} 0 ${to - from > 180 ? 1 : 0} 1 ${point(to)}`;
};
const polygon = (radius: number, sides: number, turn = 0) => Array.from({ length: sides }, (_, index) => {
  const angle = ((index / sides) * 360 + turn - 90) * (Math.PI / 180);
  return `${(32 + radius * Math.cos(angle)).toFixed(2)},${(32 + radius * Math.sin(angle)).toFixed(2)}`;
}).join(" ");

/** Small line portraits of the two cores: a watch movement, and a cracked shell. */
function PersonaMark({ persona }: { persona: PersonaId }) {
  return (
    <svg className="cmd-mark" data-persona={persona} viewBox="0 0 64 64" fill="none" aria-hidden="true">
      {persona === "jarvis" ? (
        <>
          <circle cx="32" cy="32" r="29.5" opacity=".28" />
          <path d={arc(29.5, 24, 118)} />
          <path d={arc(23.5, 150, 402)} opacity=".62" />
          <circle cx="32" cy="32" r="18" strokeDasharray="1 3.71" strokeWidth="3" opacity=".5" />
          <path d={arc(12.5, 300, 420)} data-warm />
          <circle cx="32" cy="32" r="8" />
          <circle cx="32" cy="32" r="3.2" data-core />
        </>
      ) : (
        <>
          <polygon points={polygon(29.5, 6)} opacity=".34" />
          <path d="M32 2.5 6.45 17.25v29.5" />
          <polygon points={polygon(22, 3, 180)} opacity=".62" />
          <path d="M32 54 41 36.5M12.9 21 31 18.6M51.05 21 40 33" opacity=".5" />
          <polygon points={polygon(12.5, 6, 30)} data-warm />
          <polygon points={polygon(4.6, 3)} data-core />
        </>
      )}
    </svg>
  );
}

/** Jarvis or Ultron: the look, the voice and the name you call. */
export function PersonaPicker() {
  const { persona } = useCommandPreferences();
  const canSpeak = useVoice((voice) => voice?.availability === "ready");
  return (
    <fieldset className="cmd-picker">
      <legend className="sr-only">Assistant</legend>
      {PERSONA_IDS.map((id) => {
        const { name, tagline } = PERSONAS[id];
        return (
          <div key={id} className="cmd-picker__card rounded-md" data-persona={id} data-selected={id === persona || undefined}>
            <label>
              <input type="radio" name="cmd-persona" value={id} checked={id === persona} onChange={() => updateCommandPreferences({ persona: id })} />
              <PersonaMark persona={id} />
              <span className="cmd-picker__text">
                <b>{name}{id === persona ? <Check aria-hidden="true" /> : null}</b>
                <span>{tagline}</span>
              </span>
            </label>
            <button
              type="button"
              className="cmd-picker__hear rounded-md"
              disabled={!canSpeak}
              title={canSpeak ? `Hear ${name}` : "Speech has to be set up first"}
              onClick={() => getVoice()?.preview(id)}
            >
              <Volume2 aria-hidden="true" /> <span>Hear voice<span className="sr-only">: {name}</span></span>
            </button>
          </div>
        );
      })}
    </fieldset>
  );
}
