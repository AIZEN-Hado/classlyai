import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { FaPlus, FaTrash } from 'react-icons/fa';
import api from '../../api/axios';
import { showError } from '../../utils/toast';

const base = '/student-ai/conversations';

const CourseTutor = ({ courseId }) => {
    const [status, setStatus] = useState(null);
    const [conversations, setConversations] = useState([]);
    const [active, setActive] = useState(null);
    const [messages, setMessages] = useState([]);
    const [question, setQuestion] = useState('');
    const [pending, setPending] = useState(false);

    useEffect(() => {
        let current = true;
        const load = async () => {
            try {
                const { data } = await api.get(`/student-ai/course/${courseId}/ai-status`);
                if (!current) return;
                setStatus(data);
                if (data.available) {
                    const list = await api.get(base, { params: { courseId } });
                    if (current) setConversations(list.data);
                }
            } catch {
                if (current) setStatus({ available: false });
            }
        };
        load();
        return () => { current = false; };
    }, [courseId]);

    const refresh = async () => {
        const { data } = await api.get(base, { params: { courseId } });
        setConversations(data);
    };

    const open = async id => {
        setPending(true);
        try {
            const { data } = await api.get(`${base}/${id}`);
            setActive(data);
            setMessages(data.messages);
        } catch (error) {
            showError(error, 'Could not open the conversation');
        } finally {
            setPending(false);
        }
    };

    const remove = async () => {
        if (!active || !confirm('Delete this conversation?')) return;
        setPending(true);
        try {
            await api.delete(`${base}/${active._id}`);
            setActive(null);
            setMessages([]);
            await refresh();
        } catch (error) {
            showError(error, 'Could not delete the conversation');
        } finally {
            setPending(false);
        }
    };

    const send = async event => {
        event.preventDefault();
        if (pending || !question.trim()) return;
        setPending(true);
        try {
            const conversation = active ?? (await api.post(base, { courseId })).data;
            setActive(conversation);
            const { data } = await api.post(`${base}/${conversation._id}/messages`, { message: question });
            setMessages(previous => [...previous, data.userMessage, data.assistantMessage]);
            setQuestion('');
            await refresh();
        } catch (error) {
            showError(error, 'The tutor could not answer');
        } finally {
            setPending(false);
        }
    };

    if (!status) return <p className="py-8 text-sm text-zinc-500">Loading tutor…</p>;
    if (!status.available) return <p className="py-8 text-sm text-zinc-500">{status.isBlocked
        ? 'Your tutor access has been restricted for this course.'
        : 'The local tutor is unavailable for this course.'}</p>;

    return (
        <div className="grid gap-4 md:grid-cols-[14rem_minmax(0,1fr)]">
            <aside className="rounded-lg border border-zinc-200 dark:border-zinc-800 p-3">
                <button type="button" disabled={pending} onClick={() => { setActive(null); setMessages([]); }}
                    className="flex items-center gap-2 rounded-md px-2 py-1.5 text-sm font-medium hover:bg-zinc-100 dark:hover:bg-zinc-800">
                    <FaPlus size={11} /> New conversation
                </button>
                <ul className="mt-2 max-h-[55vh] overflow-y-auto space-y-1">
                    {conversations.map(item => (
                        <li key={item._id}>
                            <button type="button" disabled={pending} onClick={() => open(item._id)} aria-current={active?._id === item._id}
                                className="block w-full truncate rounded-md px-2 py-1.5 text-left text-sm hover:bg-zinc-100 dark:hover:bg-zinc-800">
                                {item.title}
                            </button>
                        </li>
                    ))}
                </ul>
            </aside>
            <section className="flex min-h-80 flex-col rounded-lg border border-zinc-200 dark:border-zinc-800">
                {active && <div className="flex justify-end border-b border-zinc-200 px-4 py-2 dark:border-zinc-800">
                    <button type="button" disabled={pending} onClick={remove} className="text-zinc-500 hover:text-red-600" aria-label="Delete conversation">
                        <FaTrash />
                    </button>
                </div>}
                <div aria-live="polite" className="flex-1 space-y-3 overflow-y-auto p-4 max-h-[60vh]">
                    {messages.length === 0 && <p className="text-sm text-zinc-500">Ask a question about the published lessons.</p>}
                    {messages.map(message => (
                        <div key={message._id} className={`rounded-lg px-3 py-2 text-sm whitespace-pre-wrap ${message.role === 'user'
                            ? 'ml-auto max-w-[85%] bg-blue-50 dark:bg-blue-950/40'
                            : 'mr-auto max-w-[90%] bg-zinc-100 dark:bg-zinc-800'}`}>
                            <p>{message.content}</p>
                            {message.citations?.map(citation => (
                                <Link key={citation.lectureId} to={`/course/${courseId}/lecture/${citation.lectureId}`}
                                    className="mt-2 block text-xs text-blue-700 underline dark:text-blue-300">
                                    {citation.title}
                                </Link>
                            ))}
                        </div>
                    ))}
                </div>
                <form onSubmit={send} className="flex gap-2 border-t border-zinc-200 p-3 dark:border-zinc-800">
                    <input value={question} maxLength={2000} onChange={event => setQuestion(event.target.value)} aria-label="Question"
                        placeholder="Ask about this course"
                        className="min-w-0 flex-1 rounded-md border border-zinc-300 bg-transparent px-3 py-2 text-sm dark:border-zinc-700" />
                    <button disabled={pending || !question.trim()} className="rounded-md bg-blue-600 px-4 py-2 text-sm text-white disabled:opacity-50">
                        {pending ? 'Working…' : 'Send'}
                    </button>
                </form>
            </section>
        </div>
    );
};

const AIChatPanel = ({ courseId }) => <CourseTutor key={courseId} courseId={courseId} />;

export default AIChatPanel;
