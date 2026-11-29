import { GoogleOAuthProvider, useGoogleLogin, useGoogleOAuth } from '@react-oauth/google';

const clientId = import.meta.env.VITE_GOOGLE_CLIENT_ID?.trim();

const GoogleIcon = () => (
    <svg viewBox="0 0 24 24" className="w-4 h-4 shrink-0" xmlns="http://www.w3.org/2000/svg">
        <path d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92c-.26 1.37-1.04 2.53-2.21 3.31v2.77h3.57c2.08-1.92 3.28-4.74 3.28-8.09z" fill="#4285F4"/>
        <path d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84C3.99 20.53 7.7 23 12 23z" fill="#34A853"/>
        <path d="M5.84 14.09c-.22-.66-.35-1.36-.35-2.09s.13-1.43.35-2.09V7.07H2.18C1.43 8.55 1 10.22 1 12s.43 3.45 1.18 4.93l3.66-2.84z" fill="#FBBC05"/>
        <path d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 3.47 2.18 7.07l3.66 2.84c.87-2.6 3.3-4.53 6.16-4.53z" fill="#EA4335"/>
    </svg>
);

function GoogleButton({ onSuccess, onError, disabled, pending, divider }) {
    const { scriptLoadedSuccessfully } = useGoogleOAuth();
    const start = useGoogleLogin({ flow: 'auth-code', onSuccess, onError });

    return (
        <>
            <button
                type="button"
                onClick={() => start()}
                disabled={disabled || pending || !scriptLoadedSuccessfully}
                className="mt-5 flex w-full items-center justify-center gap-3 rounded-lg border border-zinc-200 dark:border-zinc-700 bg-white dark:bg-zinc-800 px-4 py-2.5 text-sm font-medium text-zinc-700 dark:text-zinc-200 shadow-sm hover:bg-zinc-50 dark:hover:bg-zinc-750 transition disabled:opacity-50 disabled:cursor-not-allowed"
            >
                <GoogleIcon />
                {pending ? 'Connecting to Google…' : 'Continue with Google'}
            </button>
            <div className="my-4 flex items-center gap-3">
                <div className="flex-1 h-px bg-zinc-200 dark:bg-zinc-700" />
                <span className="text-xs text-zinc-400 dark:text-zinc-500 font-medium">{divider}</span>
                <div className="flex-1 h-px bg-zinc-200 dark:bg-zinc-700" />
            </div>
        </>
    );
}

export default function GoogleAuthOption(props) {
    if (!clientId) return null;

    return (
        <GoogleOAuthProvider clientId={clientId}>
            <GoogleButton {...props} />
        </GoogleOAuthProvider>
    );
}
