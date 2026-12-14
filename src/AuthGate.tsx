import { useEffect, useState, type ReactNode } from "react";
import type { Session } from "@supabase/supabase-js";
import { supabase, supabaseConfigured } from "./supabase";
import { loadGameItems } from "./items";
import { loadGameSettings } from "./settings";
import { clearUserData, loadUserData } from "./storage";

export type Account = {
  userId: string; // compte Supabase (connexion Discord) : c'est lui qui porte la progression
  name: string;
  avatarUrl: string | null;
  signOut: () => Promise<void>;
};

function accountFrom(session: Session): Omit<Account, "signOut"> {
  const meta = session.user.user_metadata ?? {};
  return {
    userId: session.user.id,
    name: meta.custom_claims?.global_name ?? meta.full_name ?? meta.name ?? "Joueur",
    avatarUrl: meta.avatar_url ?? null,
  };
}

async function signOut() {
  await clearUserData();
  await supabase.auth.signOut();
  window.location.reload();
}

function signInWithDiscord() {
  return supabase.auth.signInWithOAuth({
    provider: "discord",
    options: { redirectTo: window.location.origin + window.location.pathname },
  });
}

function Screen({ children }: { children: ReactNode }) {
  return (
    <main className="auth-screen">
      <div className="auth-card">
        <span className="brand-mark">NDP</span>
        <h1>Nuzlol du pauvre</h1>
        {children}
      </div>
    </main>
  );
}

// Connexion Discord obligatoire : les données du joueur sont chargées depuis Supabase avant
// d'afficher l'application.
export function AuthGate({ children }: { children: (account: Account) => ReactNode }) {
  const [session, setSession] = useState<Session | null | undefined>(undefined);
  const [ready, setReady] = useState(false);
  const [error, setError] = useState("");
  const [redirecting, setRedirecting] = useState(false);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    if (!supabaseConfigured) return;
    supabase.auth.getSession().then(({ data }) => setSession(data.session));
    const { data } = supabase.auth.onAuthStateChange((_event, next) => {
      // Un changement de compte (autre onglet) : on repart de zéro.
      setSession((current) => {
        if (current && next && current.user.id !== next.user.id) window.location.reload();
        return next;
      });
    });
    return () => data.subscription.unsubscribe();
  }, []);

  const userId = session?.user.id;
  useEffect(() => {
    if (!userId) return;
    // Retour de Discord : on retire le code de connexion de l'adresse.
    const url = new URL(window.location.href);
    if (url.searchParams.has("code")) {
      url.searchParams.delete("code");
      window.history.replaceState(null, "", url.pathname + url.search + url.hash);
    }
    let cancelled = false;
    setError("");
    // Les réglages du jeu (table game_settings) et le catalogue des objets (table game_items) sont
    // chargés avant d'afficher l'application.
    Promise.all([loadUserData(userId), loadGameSettings(), loadGameItems()])
      .then(() => !cancelled && setReady(true))
      .catch((caught) => {
        console.error(caught);
        if (!cancelled) setError("Impossible de charger tes données. Vérifie ta connexion et réessaie.");
      });
    return () => {
      cancelled = true;
    };
  }, [userId, attempt]);

  if (!supabaseConfigured) {
    return (
      <Screen>
        <p>
          Supabase n'est pas configuré : renseigne VITE_SUPABASE_URL et VITE_SUPABASE_PUBLISHABLE_KEY
          (voir le README).
        </p>
      </Screen>
    );
  }

  if (session === undefined || (session && !ready && !error)) {
    return (
      <Screen>
        <p>Chargement de tes données...</p>
      </Screen>
    );
  }

  if (!session) {
    return (
      <Screen>
        <p>Connecte-toi avec Discord pour retrouver ta run sur tous tes appareils.</p>
        <button
          className="primary-button discord-button"
          disabled={redirecting}
          onClick={async () => {
            setRedirecting(true);
            const { error: failure } = await signInWithDiscord();
            if (failure) {
              setRedirecting(false);
              setError("Connexion Discord impossible pour l'instant. Réessaie dans un moment.");
            }
          }}
        >
          {redirecting ? "Redirection vers Discord..." : "Se connecter avec Discord"}
        </button>
        {error && <p className="auth-error">{error}</p>}
      </Screen>
    );
  }

  if (error) {
    return (
      <Screen>
        <p className="auth-error">{error}</p>
        <button className="primary-button" onClick={() => setAttempt((value) => value + 1)}>
          Réessayer
        </button>
        <button className="secondary-button" onClick={signOut}>
          Se déconnecter
        </button>
      </Screen>
    );
  }

  return <>{children({ ...accountFrom(session), signOut })}</>;
}
