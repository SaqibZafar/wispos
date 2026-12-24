import "./hud.css";
import { useCompany } from "@/context/CompanyContext";
import { TopBar } from "./TopBar";

/** The top bar of the command view above every page but the command screen. */
export default function PageTop() {
  const { selectedCompany } = useCompany();
  return <TopBar company={selectedCompany} place="page" />;
}
