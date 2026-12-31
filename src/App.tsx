import React, { useEffect } from 'react';
import { AppHeader } from '@/components/layout/AppHeader';
import { SettingsModal } from '@/components/layout/SettingsModal';
import { ToastContainer } from '@/components/ui/ToastContainer';
import { StudioWorkspace } from '@/components/studio/StudioWorkspace';
import { VoiceStudioWorkspace } from '@/components/voice/VoiceStudioWorkspace';
import { OpenSeoWorkspace } from '@/components/seo/OpenSeoWorkspace';
import { CapRecorderWorkspace } from '@/components/cap/CapRecorderWorkspace';
import { PlannerWorkspace } from '@/components/planner/PlannerWorkspace';
import { WhisprModal } from '@/components/whispr/WhisprModal';
import { useStudioStore } from '@/store/useStudioStore';
import { fetchCapabilities } from '@/services/aiClient';

export const App: React.FC = () => {
  const activeTab = useStudioStore((s) => s.activeTab);
  const hydrateFromIdb = useStudioStore((s) => s.hydrateFromIdb);
  const setWhisprOpen = useStudioStore((s) => s.setWhisprOpen);

  useEffect(() => {
    fetchCapabilities();
    hydrateFromIdb();

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.altKey && e.key.toLowerCase() === 'v') {
        e.preventDefault();
        setWhisprOpen(true);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [hydrateFromIdb, setWhisprOpen]);

  return (
    <div className="min-h-screen flex flex-col studio-mesh-bg">
      <AppHeader />

      <main className="flex-1 w-full max-w-[1440px] mx-auto px-3 sm:px-6 py-5 pb-24 lg:pb-8">
        {activeTab === 'studio' && <StudioWorkspace />}
        {activeTab === 'voice' && <VoiceStudioWorkspace />}
        {activeTab === 'seo' && <OpenSeoWorkspace />}
        {activeTab === 'cap' && <CapRecorderWorkspace />}
        {activeTab === 'planner' && <PlannerWorkspace />}
      </main>

      <SettingsModal />
      <WhisprModal />
      <ToastContainer />
    </div>
  );
};

export default App;
