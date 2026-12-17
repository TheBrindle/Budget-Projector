'use client';

import { useEffect, useState } from 'react';
import { configured, createClient } from '@/lib/supabase';
import { User } from '@supabase/supabase-js';
import AuthForm from '@/components/AuthForm';
import CashFlowApp from '@/components/CashFlowApp';

export default function Home() {
  const [user, setUser] = useState<User | null>(null);
  const [loading, setLoading] = useState(true);
  const [previewMode, setPreviewMode] = useState(false);

  useEffect(() => {
    if (!configured) {
      setPreviewMode(new URLSearchParams(window.location.search).has('demo'));
      setLoading(false);
      return;
    }
    const supabase = createClient();
    const { data: { subscription } } = supabase.auth.onAuthStateChange((_event, session) => {
      setUser(session?.user ?? null);
      setLoading(false);
      // Exit preview mode if user logs in
      if (session?.user) setPreviewMode(false);
    });

    return () => subscription.unsubscribe();
  }, []);

  if (loading) {
    return (
      <div className="min-h-screen bg-gray-950 flex items-center justify-center">
        <div className="text-gray-400">Loading...</div>
      </div>
    );
  }

  // Preview mode - sandboxed, no database saves
  if (previewMode) {
    return <CashFlowApp key="preview" user={null} onExitPreview={() => setPreviewMode(false)} />;
  }

  if (!user) return <AuthForm onPreview={() => setPreviewMode(true)} />;
  return <CashFlowApp key={user.id} user={user} />;
}
