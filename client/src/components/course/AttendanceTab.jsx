import { useState, useEffect, useCallback } from 'react';
import { FaCalendarPlus, FaDownload, FaFlag } from 'react-icons/fa';
import api from '../../api/axios';
import { showSuccess, showError } from '../../utils/toast';

const statuses = [
    { id: 'present', label: 'Present' },
    { id: 'late', label: 'Late' },
    { id: 'absent', label: 'Absent' },
];
const card = 'bg-white dark:bg-zinc-900 rounded-xl border border-zinc-200 dark:border-zinc-800 shadow-sm';
const input = 'rounded-md border border-zinc-300 dark:border-zinc-700 bg-zinc-50 dark:bg-zinc-950 px-3 py-2 text-sm text-zinc-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-zinc-400';
const button = 'bg-zinc-900 dark:bg-blue-600 text-white px-4 py-2 rounded-md text-xs font-semibold hover:bg-zinc-800 dark:hover:bg-blue-700 disabled:opacity-70 disabled:cursor-not-allowed transition-colors';

// Teachers create class sessions, mark the register and see who is falling behind. `canMark` is the manage-students permission.
const AttendanceTab = ({ courseId, canMark }) => {
    const [sessions, setSessions] = useState([]);
    const [summary, setSummary] = useState([]);
    const [threshold, setThreshold] = useState(75);
    const [title, setTitle] = useState('');
    const [heldAt, setHeldAt] = useState('');
    const [open, setOpen] = useState(null); // { session, students }
    const [marks, setMarks] = useState({});
    const [saving, setSaving] = useState(false);
    const [editing, setEditing] = useState(null); // { id, email, phone } while a parent's contact is being corrected

    const load = useCallback(async () => {
        try {
            const [list, totals] = await Promise.all([
                api.get(`/attendance/${courseId}/sessions`),
                api.get(`/attendance/${courseId}/summary`, { params: { threshold } }),
            ]);
            setSessions(list.data);
            setSummary(totals.data.students);
        } catch (error) {
            if (!error.handled) showError(error, 'Failed to load attendance');
        }
    }, [courseId, threshold]);

    useEffect(() => { load(); }, [load]);

    const createSession = async (e) => {
        e.preventDefault();
        try {
            await api.post(`/attendance/${courseId}/sessions`, { title, ...(heldAt && { heldAt: new Date(heldAt).toISOString() }) });
            setTitle('');
            setHeldAt('');
            showSuccess('Class added');
            load();
        } catch (error) {
            if (!error.handled) showError(error, 'Failed to add class');
        }
    };

    const openSession = async (sessionId) => {
        try {
            const { data } = await api.get(`/attendance/${courseId}/sessions/${sessionId}`);
            setOpen(data);
            // Students not marked yet start as present, so the teacher only has to flip the absentees.
            setMarks(Object.fromEntries(data.students.map(student => [student._id, student.status || 'present'])));
        } catch (error) {
            if (!error.handled) showError(error, 'Failed to open the register');
        }
    };

    const save = async () => {
        setSaving(true);
        try {
            await api.put(`/attendance/${courseId}/sessions/${open.session._id}/marks`, {
                marks: Object.entries(marks).map(([studentId, status]) => ({ studentId, status })),
            });
            showSuccess('Attendance saved. Absent students’ guardians are emailed in an hour unless you change the mark.');
            setOpen(null);
            load();
        } catch (error) {
            if (!error.handled) showError(error, 'Failed to save attendance');
        } finally {
            setSaving(false);
        }
    };

    const saveGuardian = async (e) => {
        e.preventDefault();
        try {
            await api.put(`/attendance/${courseId}/students/${editing.id}/guardian`, { guardianEmail: editing.email, guardianPhone: editing.phone });
            setOpen(current => ({
                ...current,
                students: current.students.map(student => (student._id === editing.id
                    ? { ...student, guardianEmail: editing.email.trim().toLowerCase(), guardianPhone: editing.phone.replace(/[\s-]/g, '') } : student)),
            }));
            setEditing(null);
            showSuccess('Parent contact saved');
        } catch (error) {
            if (!error.handled) showError(error, 'Failed to save parent contact');
        }
    };

    const download = async () => {
        try {
            const { data } = await api.get(`/attendance/${courseId}/export.csv`, { params: { threshold }, responseType: 'blob' });
            const link = document.createElement('a');
            link.href = URL.createObjectURL(data);
            link.download = 'attendance.csv';
            link.click();
            URL.revokeObjectURL(link.href);
        } catch (error) {
            if (!error.handled) showError(error, 'Failed to download');
        }
    };

    return (
        <div className="space-y-6">
            <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
                <div className={`${card} lg:col-span-2 overflow-hidden`}>
                    <div className="px-4 sm:px-6 py-4 border-b border-zinc-100 dark:border-zinc-800">
                        <h2 className="text-base font-semibold text-zinc-800 dark:text-white">Classes</h2>
                    </div>
                    <ul className="divide-y divide-zinc-100 dark:divide-zinc-800">
                        {sessions.length === 0 && <li className="px-6 py-8 text-center text-xs text-zinc-400">No classes yet. Add one to start marking attendance.</li>}
                        {sessions.map(session => (
                            <li key={session._id} className="px-4 sm:px-6 py-3 flex items-center justify-between gap-3">
                                <div className="min-w-0">
                                    <p className="text-sm font-medium text-zinc-900 dark:text-white truncate">{session.title}</p>
                                    <p className="text-xs text-zinc-500">
                                        {new Date(session.heldAt).toLocaleString()} · {session.marked ? `${session.absent} absent of ${session.marked} marked` : 'not marked'}
                                    </p>
                                </div>
                                <button onClick={() => openSession(session._id)} className="text-xs font-semibold text-blue-600 dark:text-blue-400 hover:underline whitespace-nowrap">
                                    {canMark ? (session.marked ? 'Edit register' : 'Mark register') : 'View register'}
                                </button>
                            </li>
                        ))}
                    </ul>
                </div>

                {canMark && (
                    <form onSubmit={createSession} className={`${card} p-6 space-y-4 h-fit`}>
                        <h2 className="text-sm font-semibold text-zinc-900 dark:text-white flex items-center gap-2"><FaCalendarPlus className="text-zinc-400" /> Add a class</h2>
                        <div>
                            <label className="block text-[11px] font-semibold text-zinc-400 mb-1">Title</label>
                            <input className={`${input} w-full`} value={title} onChange={e => setTitle(e.target.value)} placeholder="Algebra revision" maxLength={200} required />
                        </div>
                        <div>
                            <label className="block text-[11px] font-semibold text-zinc-400 mb-1">Date and time (leave empty for now)</label>
                            <input type="datetime-local" className={`${input} w-full`} value={heldAt} onChange={e => setHeldAt(e.target.value)} />
                        </div>
                        <button type="submit" className={`${button} w-full`}>Add class</button>
                    </form>
                )}
            </div>

            {open && (
                <div className={`${card} overflow-hidden`}>
                    <div className="px-4 sm:px-6 py-4 border-b border-zinc-100 dark:border-zinc-800 flex flex-wrap items-center justify-between gap-3">
                        <h2 className="text-base font-semibold text-zinc-800 dark:text-white">{open.session.title}</h2>
                        {canMark && (
                            <button onClick={() => setMarks(Object.fromEntries(open.students.map(student => [student._id, 'present'])))} className="text-xs font-semibold text-zinc-500 hover:underline">
                                Mark everyone present
                            </button>
                        )}
                    </div>
                    <ul className="divide-y divide-zinc-100 dark:divide-zinc-800">
                        {open.students.length === 0 && <li className="px-6 py-8 text-center text-xs text-zinc-400">No students are enrolled yet.</li>}
                        {open.students.map(student => (
                            <li key={student._id} className="px-4 sm:px-6 py-3 flex flex-wrap items-center justify-between gap-3">
                                <div className="min-w-0">
                                    <p className="text-sm font-medium text-zinc-900 dark:text-white">{student.name}</p>
                                    <p className="text-xs text-zinc-500">{student.email}</p>
                                    {canMark && (editing?.id === student._id ? (
                                        <form onSubmit={saveGuardian} className="flex flex-wrap items-center gap-2 mt-2">
                                            <input type="email" aria-label="Parent email" className={`${input} py-1 text-xs`} placeholder="parent@example.com"
                                                value={editing.email} onChange={e => setEditing({ ...editing, email: e.target.value })} />
                                            <input type="tel" aria-label="Parent phone" className={`${input} py-1 text-xs w-36`} placeholder="+91 98000 00000"
                                                value={editing.phone} onChange={e => setEditing({ ...editing, phone: e.target.value })} />
                                            <button type="submit" className="text-xs font-semibold text-blue-600 dark:text-blue-400 hover:underline">Save</button>
                                            <button type="button" onClick={() => setEditing(null)} className="text-xs text-zinc-500 hover:underline">Cancel</button>
                                        </form>
                                    ) : (
                                        <p className="text-xs text-zinc-500 mt-0.5">
                                            {student.guardianEmail ? `Parent: ${student.guardianEmail}` : <span className="text-amber-600 dark:text-amber-400">No parent email, so absence alerts go to the student</span>}
                                            {' '}
                                            <button type="button" onClick={() => setEditing({ id: student._id, email: student.guardianEmail ?? '', phone: student.guardianPhone ?? '' })}
                                                className="text-blue-600 dark:text-blue-400 hover:underline">Edit</button>
                                        </p>
                                    ))}
                                </div>
                                <div className="flex gap-1" role="radiogroup" aria-label={`Attendance for ${student.name}`}>
                                    {statuses.map(({ id, label }) => (
                                        <button
                                            key={id}
                                            type="button"
                                            role="radio"
                                            aria-checked={marks[student._id] === id}
                                            disabled={!canMark}
                                            onClick={() => setMarks(current => ({ ...current, [student._id]: id }))}
                                            className={`px-3 py-1.5 rounded-md text-xs font-semibold border transition-colors disabled:cursor-default ${marks[student._id] === id
                                                ? id === 'absent' ? 'bg-red-600 border-red-600 text-white' : id === 'late' ? 'bg-amber-500 border-amber-500 text-white' : 'bg-green-600 border-green-600 text-white'
                                                : 'border-zinc-300 dark:border-zinc-700 text-zinc-500'}`}
                                        >
                                            {label}
                                        </button>
                                    ))}
                                </div>
                            </li>
                        ))}
                    </ul>
                    <div className="px-4 sm:px-6 py-4 border-t border-zinc-100 dark:border-zinc-800 flex items-center justify-end gap-3">
                        <button onClick={() => setOpen(null)} className="text-xs font-semibold text-zinc-500 hover:underline">Close</button>
                        {canMark && <button onClick={save} disabled={saving || open.students.length === 0} className={button}>{saving ? 'Saving...' : 'Save attendance'}</button>}
                    </div>
                </div>
            )}

            <div className={`${card} overflow-hidden`}>
                <div className="px-4 sm:px-6 py-4 border-b border-zinc-100 dark:border-zinc-800 flex flex-wrap items-center justify-between gap-3">
                    <h2 className="text-base font-semibold text-zinc-800 dark:text-white">Attendance by student</h2>
                    <div className="flex items-center gap-3">
                        <label className="text-xs text-zinc-500 flex items-center gap-2">
                            Flag below
                            <input type="number" min="0" max="100" className={`${input} w-20 py-1`} value={threshold}
                                onChange={e => setThreshold(Math.min(100, Math.max(0, Number(e.target.value) || 0)))} />%
                        </label>
                        <button onClick={download} className="text-xs font-semibold text-blue-600 dark:text-blue-400 flex items-center gap-1 hover:underline">
                            <FaDownload size={11} /> Download for Excel
                        </button>
                    </div>
                </div>
                <div className="overflow-x-auto">
                    <table className="w-full text-left border-collapse">
                        <thead>
                            <tr className="bg-zinc-50/50 dark:bg-zinc-950/50 border-b border-zinc-100 dark:border-zinc-800 text-xs text-zinc-500 font-medium">
                                <th className="px-4 sm:px-6 py-3">Student</th>
                                <th className="px-4 sm:px-6 py-3">Attended</th>
                                <th className="px-4 sm:px-6 py-3">Attendance</th>
                            </tr>
                        </thead>
                        <tbody className="divide-y divide-zinc-100 dark:divide-zinc-800">
                            {summary.length === 0 && <tr><td colSpan="3" className="px-6 py-8 text-center text-xs text-zinc-400">No students enrolled.</td></tr>}
                            {summary.map(row => (
                                <tr key={row._id}>
                                    <td className="px-4 sm:px-6 py-3">
                                        <p className="text-sm font-medium text-zinc-900 dark:text-white">{row.name}</p>
                                        <p className="text-xs text-zinc-500">{row.email}</p>
                                    </td>
                                    <td className="px-4 sm:px-6 py-3 text-sm text-zinc-600 dark:text-zinc-300">{row.attended} of {row.marked}</td>
                                    <td className="px-4 sm:px-6 py-3 text-sm">
                                        {row.percent === null ? <span className="text-zinc-400">No classes marked</span> : (
                                            <span className={`inline-flex items-center gap-1 font-semibold ${row.flagged ? 'text-red-600 dark:text-red-400' : 'text-zinc-700 dark:text-zinc-200'}`}>
                                                {row.flagged && <FaFlag size={11} aria-label="Below the attendance threshold" />}{row.percent}%
                                            </span>
                                        )}
                                    </td>
                                </tr>
                            ))}
                        </tbody>
                    </table>
                </div>
            </div>
        </div>
    );
};

export default AttendanceTab;
