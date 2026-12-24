import { lazy, Suspense } from "react";
import { Contained } from "../hud/Contained";

const PageTop = lazy(() => import("../hud/PageTop"));

/** The bar of the command view above a page. Its row is kept free before it arrives, and a bar that fails leaves the page at work. */
export default function FrameTop() {
  return (
    <Contained>
      <Suspense fallback={null}>
        <PageTop />
      </Suspense>
    </Contained>
  );
}
