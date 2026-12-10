import { useEffect } from "react";
import { Header } from "./ui/Header";
import { LeftDrawer } from "./ui/LeftDrawer";
import { Viewport } from "./ui/Viewport";
import { Inspector } from "./ui/Inspector";
import { Timeline } from "./ui/timeline/Timeline";
import { installPlayback } from "./state/playback";
import { boot, installAutosave } from "./state/persistence";
import { installShortcuts } from "./state/shortcuts";
import { installMedia } from "./media/assets";
import { installMediaEngine } from "./media/engine";
import { installLibrary } from "./media/library";
import { BinDragGhost } from "./ui/MediaBin";
import { ExportModal } from "./ui/ExportModal";

export default function App() {
  useEffect(() => {
    const off = [installPlayback(), installAutosave(), installShortcuts(), installMedia(), installMediaEngine(), installLibrary()];
    void boot();
    return () => off.forEach((f) => f());
  }, []);

  return (
    <div className="grid h-full grid-rows-[40px_minmax(0,1fr)_38vh] bg-void">
      <Header />
      <div className="grid min-h-0 grid-cols-[300px_minmax(0,1fr)_280px] border-b border-line">
        <LeftDrawer />
        <Viewport />
        <Inspector />
      </div>
      <Timeline />
      <BinDragGhost />
      <ExportModal />
    </div>
  );
}
