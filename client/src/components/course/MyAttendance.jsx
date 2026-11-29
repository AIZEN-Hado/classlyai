import { useState, useEffect } from 'react';
import api from '../../api/axios';
import { showError } from '../../utils/toast';

const badge = {
    present: 'bg-green-100 text-green-700 dark:bg-green-900/30 dark:text-green-400',
    late: 'bg-amber-100 text-amber-700 dark:bg-amber-900/30 dark:text-amber-400',
    absent: 'bg-red-100 text-red-700 dark:bg-red-900/30 dark:text-red-400',
};

// A student's own attendance in one course.
const MyAttendance = ({ courseId }) => {
    const [record, setRecord] = useState(null);

    useEffect(() => {
        api.get(`/attendance/${courseId}/mine`).then(res => setRecord(res.data)).catch(error => {
            if (!error.handled) showError(error, 'Failed to load attendance');
        });
    }, [courseId]);

    if (!record) return <p className="text-xs text-zinc-400">Loading...</p>;

    return (
        <div className="bg-white dark:bg-zinc-900 rounded-xl border border-zinc-200 dark:border-zinc-800 shadow-sm overflow-hidden">
            <div className="px-4 sm:px-6 py-4 border-b border-zinc-100 dark:border-zinc-800">
                <h2 className="text-base font-semibold text-zinc-800 dark:text-white">My attendance</h2>
                <p className="text-sm text-zinc-500 mt-1">
                    {record.percent === null ? 'No classes have been marked yet.' : `${record.percent}% (attended ${record.attended} of ${record.marked} classes)`}
                </p>
            </div>
            <ul className="divide-y divide-zinc-100 dark:divide-zinc-800">
                {record.sessions.map(session => (
                    <li key={session._id} className="px-4 sm:px-6 py-3 flex items-center justify-between gap-3">
                        <div className="min-w-0">
                            <p className="text-sm font-medium text-zinc-900 dark:text-white truncate">{session.title}</p>
                            <p className="text-xs text-zinc-500">{new Date(session.heldAt).toLocaleString()}</p>
                        </div>
                        <span className={`px-2.5 py-1 rounded-md text-xs font-semibold capitalize ${badge[session.status]}`}>{session.status}</span>
                    </li>
                ))}
            </ul>
        </div>
    );
};

export default MyAttendance;
