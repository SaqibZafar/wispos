import "./hud.css";
import { INTERFACE_SHORTCUT, useInterfaceSwitch } from "./interface-switch";

/** Without an organization the classic interface has no menu to hold the entry back. */
export default function ClassicReturn() {
  const { label, icon: Icon, onClick } = useInterfaceSwitch();
  return (
    <button type="button" className="cmd-return" title={`${label} (${INTERFACE_SHORTCUT})`} onClick={onClick}>
      <Icon aria-hidden="true" /> {label}
    </button>
  );
}
