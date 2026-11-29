import { useState, useContext } from 'react';
import { useNavigate, Link } from 'react-router-dom';
import GoogleAuthOption from './GoogleAuthOption';
import AuthContext from '../../context/AuthContext';
import { showSuccess, showError, showWarning } from '../../utils/toast';
import { FaGraduationCap, FaChalkboardTeacher, FaRobot, FaBullhorn } from 'react-icons/fa';

const features = [
    { icon: FaGraduationCap, text: 'Progress for every enrolled course, lecture by lecture' },
    { icon: FaChalkboardTeacher, text: 'A curriculum editor for sections, lectures and quizzes' },
    { icon: FaRobot, text: 'A study assistant that answers questions about your lectures' },
    { icon: FaBullhorn, text: 'Announcements from instructors as they post them' },
];

const Login = () => {
    const [formData, setFormData] = useState({ email: '', password: '' });
    const [isLoading, setIsLoading] = useState(false);
    const [isGoogleLoading, setIsGoogleLoading] = useState(false);
    const { login, googleLogin } = useContext(AuthContext);
    const navigate = useNavigate();

    const { email, password } = formData;
    const onChange = (e) => setFormData(prev => ({ ...prev, [e.target.name]: e.target.value }));

    const handleGoogleSuccess = async (codeResponse) => {
        setIsGoogleLoading(true);
        try {
            const user = await googleLogin(codeResponse.code);
            navigate('/');
            if (user.warnings?.length > 0) {
                showWarning(`You have ${user.warnings.length} warning${user.warnings.length > 1 ? 's' : ''} on your account. Check your profile for details.`);
            } else {
                showSuccess('Logged in successfully');
            }
        } catch (error) {
            if (!error.handled) {
                const isBlocked = error.response?.status === 403;
                if (isBlocked) {
                    showError('Your account has been blocked. Contact admin for help.');
                } else {
                    showError(error, 'Google sign-in failed');
                }
            }
        } finally {
            setIsGoogleLoading(false);
        }
    };

    const onSubmit = async (e) => {
        e.preventDefault();
        if (isLoading) return;
        setIsLoading(true);
        try {
            const user = await login(email, password);
            navigate('/');
            if (user.warnings?.length > 0) {
                showWarning(`You have ${user.warnings.length} warning${user.warnings.length > 1 ? 's' : ''} on your account. Check your profile for details.`);
            } else {
                showSuccess('Logged in successfully');
            }
        } catch (error) {
            if (!error.handled) {
                const isBlocked = error.response?.status === 403;
                if (isBlocked) {
                    showError('Your account has been blocked. Contact admin for help.');
                } else {
                    showError(error, 'Invalid credentials');
                }
            }
        } finally {
            setIsLoading(false);
        }
    };

    return (
        <div className="h-screen overflow-hidden flex bg-zinc-50 dark:bg-zinc-950">

            {/* ── Left branding panel (hidden on mobile) ── */}
            <div className="hidden lg:flex lg:w-[52%] xl:w-[55%] relative flex-col bg-zinc-900 dark:bg-zinc-950 overflow-hidden">
                {/* Ruled notebook lines */}
                <div className="absolute inset-0 bg-[repeating-linear-gradient(to_bottom,transparent_0,transparent_31px,rgba(255,255,255,0.04)_31px,rgba(255,255,255,0.04)_32px)]" />

                <div className="relative z-10 flex flex-col h-full p-8 xl:p-12 justify-center">
                    <div className="mb-8 max-w-md">
                        <h1 className="text-4xl xl:text-5xl font-medium text-white leading-[1.08] tracking-[-0.02em]">
                            Build courses and follow every lecture
                        </h1>
                        <p className="mt-4 text-zinc-400 text-base leading-7">
                            Instructors publish sections, lectures and quizzes. Students see their progress and ask a study assistant about what they are watching.
                        </p>
                    </div>

                    <div className="space-y-3">
                        {features.map(({ icon, text }) => {
                            const Icon = icon;
                            return (
                                <div key={text} className="flex items-start gap-3">
                                    <div className="w-7 h-7 rounded-lg bg-white/5 border border-white/10 flex items-center justify-center shrink-0">
                                        <Icon className="text-zinc-400 text-xs" />
                                    </div>
                                    <p className="text-zinc-400 text-sm leading-7">{text}</p>
                                </div>
                            );
                        })}
                    </div>
                </div>
            </div>

            {/* ── Right form panel ── */}
            <div className="flex-1 flex flex-col justify-center px-6 sm:px-10 lg:px-14 xl:px-20 bg-white dark:bg-zinc-900 overflow-y-auto">
                <div className="w-full max-w-sm mx-auto lg:mx-0">
                    <h2 className="text-2xl font-medium text-zinc-900 dark:text-white">
                        Sign in to Classly
                    </h2>
                    <p className="mt-1 text-sm text-zinc-500 dark:text-zinc-400">
                        Enter your email and password
                    </p>

                    <GoogleAuthOption
                        disabled={isLoading}
                        pending={isGoogleLoading}
                        onSuccess={handleGoogleSuccess}
                        onError={() => showError('Google sign-in failed')}
                        divider="or sign in with email"
                    />

                    {/* Email/password form */}
                    <form onSubmit={onSubmit} className="mt-5 space-y-4">
                        <div>
                            <label htmlFor="email" className="block text-sm font-medium text-zinc-700 dark:text-zinc-300 mb-1">
                                Email address
                            </label>
                            <input
                                id="email"
                                name="email"
                                type="email"
                                autoComplete="email"
                                required
                                value={email}
                                onChange={onChange}
                                placeholder="you@example.com"
                                className="block w-full rounded-lg border border-zinc-200 dark:border-zinc-700 bg-zinc-50 dark:bg-zinc-800 px-4 py-2.5 text-sm text-zinc-900 dark:text-white placeholder-zinc-400 focus:outline-none focus:ring-2 focus:ring-blue-500/30 focus:border-blue-500 dark:focus:border-blue-500 transition"
                            />
                        </div>

                        <div>
                            <label htmlFor="password" className="block text-sm font-medium text-zinc-700 dark:text-zinc-300 mb-1">
                                Password
                            </label>
                            <input
                                id="password"
                                name="password"
                                type="password"
                                autoComplete="current-password"
                                required
                                value={password}
                                onChange={onChange}
                                placeholder="••••••••"
                                className="block w-full rounded-lg border border-zinc-200 dark:border-zinc-700 bg-zinc-50 dark:bg-zinc-800 px-4 py-2.5 text-sm text-zinc-900 dark:text-white placeholder-zinc-400 focus:outline-none focus:ring-2 focus:ring-blue-500/30 focus:border-blue-500 dark:focus:border-blue-500 transition"
                            />
                        </div>

                        <button
                            type="submit"
                            disabled={isLoading}
                            className="mt-1 flex w-full justify-center items-center gap-2 rounded-lg bg-blue-600 px-4 py-2.5 text-sm font-medium text-white shadow-sm hover:bg-blue-700 transition disabled:opacity-50 disabled:cursor-not-allowed"
                        >
                            {isLoading ? (
                                <>
                                    <svg className="animate-spin h-4 w-4" xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24">
                                        <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" />
                                        <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4zm2 5.291A7.962 7.962 0 014 12H0c0 3.042 1.135 5.824 3 7.938l3-2.647z" />
                                    </svg>
                                    Signing in...
                                </>
                            ) : 'Sign in'}
                        </button>
                    </form>

                    <p className="mt-5 text-center text-sm text-zinc-500 dark:text-zinc-400">
                        Don't have an account?{' '}
                        <Link to="/register" className="font-medium text-blue-600 hover:text-blue-500 dark:text-blue-400 dark:hover:text-blue-300 transition-colors">
                            Create one free
                        </Link>
                    </p>
                </div>
            </div>
        </div>
    );
};

export default Login;
