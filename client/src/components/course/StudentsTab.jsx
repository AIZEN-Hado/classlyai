import { useState, useEffect } from 'react';
import { useNavigate } from 'react-router-dom';
import { FaChartBar, FaHistory, FaBan, FaTrash, FaSearch, FaUserPlus, FaFileExcel } from 'react-icons/fa';
import { readSheet } from 'read-excel-file/browser';
import api from '../../api/axios';
import Pagination from '../ui/Pagination';
import { showSuccess, showError } from '../../utils/toast';

const StudentsTab = ({
    courseId,
    course,
    // AI chat viewer
    onToggleAIBlock,
}) => {
    const navigate = useNavigate();

    const [enrolledStudents, setEnrolledStudents] = useState([]);
    const [studentsLoaded, setStudentsLoaded] = useState(false);
    const [studentPage, setStudentPage] = useState(1);
    const [studentTotalPages, setStudentTotalPages] = useState(1);
    const [studentKeyword, setStudentKeyword] = useState('');
    const [debouncedStudentKeyword, setDebouncedStudentKeyword] = useState('');
    const [enrollEmail, setEnrollEmail] = useState('');
    const [guardianEmail, setGuardianEmail] = useState('');
    const [guardianPhone, setGuardianPhone] = useState('');
    const [isImporting, setIsImporting] = useState(false);
    const [importResult, setImportResult] = useState(null);
    const [isEnrolling, setIsEnrolling] = useState(false);
    const [studentLimit, setStudentLimit] = useState(15);
    const [studentTotal, setStudentTotal] = useState(0);

    // Fetch students with pagination
    const fetchStudents = async (page = 1, keyword = '') => {
        try {
            const res = await api.get(`/courses/${courseId}/progresses?page=${page}&limit=${studentLimit}&keyword=${keyword}`);
            setEnrolledStudents(res.data.progresses || res.data);
            setStudentTotalPages(res.data.pages || 1);
            setStudentTotal(res.data.total || 0);
            setStudentsLoaded(true);
        } catch (err) {
            console.error("Failed to fetch students", err);
        }
    };

    // Debounce student search
    useEffect(() => {
        const timer = setTimeout(() => {
            setDebouncedStudentKeyword(studentKeyword);
            setStudentPage(1);
        }, 500);
        return () => clearTimeout(timer);
    }, [studentKeyword]);

    // Fetch students when page, limit or search changes
    useEffect(() => {
        fetchStudents(studentPage, debouncedStudentKeyword);
    }, [studentPage, studentLimit, debouncedStudentKeyword]);

    // Enroll student by email
    const handleEnrollStudent = async (e) => {
        e.preventDefault();
        setIsEnrolling(true);
        try {
            await api.post(`/courses/${courseId}/enroll`, { email: enrollEmail, guardianEmail, guardianPhone });
            setEnrollEmail('');
            setGuardianEmail('');
            setGuardianPhone('');
            showSuccess('Student enrolled successfully');
            fetchStudents(studentPage, debouncedStudentKeyword);
        } catch (error) {
            if (!error.handled) {
                showError(error, 'Error enrolling student');
            }
        } finally {
            setIsEnrolling(false);
        }
    };

    // Read an .xlsx student list in the browser and send its rows. The first row holds the headings: Email, then optionally
    // Parent/Guardian email and phone, in any order.
    const handleImport = async (e) => {
        const file = e.target.files?.[0];
        e.target.value = '';
        if (!file) return;
        setIsImporting(true);
        setImportResult(null);
        try {
            const sheet = await readSheet(file);
            const headers = (sheet[0] || []).map(cell => String(cell ?? '').trim().toLowerCase());
            const column = (pattern) => headers.findIndex(heading => pattern.test(heading));
            const emailAt = column(/^(student\s*)?e-?mail(\s*address)?$/);
            const guardianEmailAt = column(/(parent|guardian).*e-?mail/);
            const guardianPhoneAt = column(/(parent|guardian)?.*(phone|mobile)/);
            if (emailAt === -1) return showError('The first row of the sheet must have an "Email" column.');
            const cell = (row, at) => (at === -1 || row[at] == null ? '' : String(row[at]).trim());
            const rows = sheet.slice(1).filter(row => cell(row, emailAt)).map(row => ({
                email: cell(row, emailAt), guardianEmail: cell(row, guardianEmailAt), guardianPhone: cell(row, guardianPhoneAt),
            }));
            if (rows.length === 0) return showError('No students found in the sheet.');
            if (rows.length > 500) return showError('Import at most 500 students at a time.');
            const { data } = await api.post(`/attendance/${courseId}/import`, { rows });
            setImportResult(data);
            fetchStudents(studentPage, debouncedStudentKeyword);
        } catch (error) {
            if (!error.handled) showError(error, 'Could not import that file. Use an .xlsx file.');
        } finally {
            setIsImporting(false);
        }
    };

    // Remove student from course
    const handleRemoveStudent = async (studentId, studentName) => {
        if (!window.confirm(`Are you sure you want to remove ${studentName} from this course? Progress will be lost.`)) return;
        try {
            await api.delete(`/courses/${courseId}/enroll/${studentId}`);
            showSuccess('Student removed from course');
            fetchStudents(studentPage, debouncedStudentKeyword);
        } catch (error) {
            if (!error.handled) {
                showError('Failed to remove student');
            }
        }
    };

    return (
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
            {/* Left: Student List */}
            <div className="lg:col-span-2 space-y-4">
                {/* Header */}
                <div className="flex items-start sm:items-end justify-between gap-3">
                    <div className="min-w-0">
                        <h2 className="text-base sm:text-lg font-semibold text-zinc-800 dark:text-white">Manage students</h2>
                        <p className="hidden sm:block text-sm text-zinc-500 dark:text-zinc-400 mt-1">View and manage enrolled students</p>
                    </div>
                </div>

                {/* Search */}
                <div className="flex items-center gap-4 bg-white dark:bg-zinc-900 p-4 rounded-xl border border-zinc-200 dark:border-zinc-800 shadow-sm">
                    <div className="relative flex-1">
                        <FaSearch className="absolute left-3 top-1/2 -translate-y-1/2 text-zinc-400 text-xs" />
                        <input
                            type="text"
                            placeholder="Search by name or email"
                            className="w-full bg-zinc-50 dark:bg-zinc-950 border border-zinc-200 dark:border-zinc-800 rounded-lg pl-9 pr-4 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-zinc-200 dark:focus:ring-zinc-700 transition-colors"
                            value={studentKeyword}
                            onChange={(e) => setStudentKeyword(e.target.value)}
                        />
                    </div>
                </div>

                {/* Table */}
                <div className="bg-white dark:bg-zinc-900 rounded-xl border border-zinc-200 dark:border-zinc-800 shadow-sm overflow-hidden">
                    <div className="overflow-x-auto">
                        <table className="w-full text-left border-collapse">
                            <thead>
                                <tr className="bg-zinc-50/50 dark:bg-zinc-950/50 border-b border-zinc-100 dark:border-zinc-800 text-xs text-zinc-500 font-medium ">
                                    <th className="px-4 sm:px-6 py-4">Student</th>
                                    <th className="px-4 sm:px-6 py-4 hidden sm:table-cell">Enrolled date</th>
                                    <th className="px-4 sm:px-6 py-4 text-right">Actions</th>
                                </tr>
                            </thead>
                            <tbody className="divide-y divide-zinc-100 dark:divide-zinc-800">
                                {!studentsLoaded ? (
                                    <tr><td colSpan="3" className="px-6 py-8 text-center text-xs text-zinc-400">Loading...</td></tr>
                                ) : enrolledStudents.length > 0 ? (
                                    enrolledStudents.map((prog) => (
                                        <tr key={prog._id} className="hover:bg-zinc-50 dark:hover:bg-zinc-800/50 transition-colors group">
                                            <td className="px-4 sm:px-6 py-4">
                                                <div className="flex items-center gap-3">
                                                    <div className="w-8 h-8 rounded-full bg-zinc-100 dark:bg-zinc-800 flex items-center justify-center text-xs font-semibold text-zinc-500 border border-zinc-200 dark:border-zinc-700 uppercase">
                                                        {prog.student?.name?.charAt(0) || '?'}
                                                    </div>
                                                    <div>
                                                        <p className="text-sm font-medium text-zinc-900 dark:text-white">{prog.student?.name}</p>
                                                        <p className="text-xs text-zinc-500 dark:text-zinc-400">{prog.student?.email}</p>
                                                    </div>
                                                </div>
                                            </td>
                                            <td className="px-4 sm:px-6 py-4 text-xs text-zinc-500 hidden sm:table-cell">
                                                {new Date(prog.createdAt).toLocaleDateString()}
                                            </td>
                                            <td className="px-4 sm:px-6 py-4 text-right">
                                                <div className="flex items-center justify-end gap-1">
                                                    <button
                                                        onClick={() => navigate(`/admin/course/${courseId}/student/${prog.student?._id}/progress`)}
                                                        className="text-blue-500 hover:text-blue-600 dark:hover:text-blue-400 p-2 rounded hover:bg-blue-50 dark:hover:bg-blue-900/20 transition-colors sm:opacity-0 sm:group-hover:opacity-100 focus:opacity-100"
                                                        title="View progress"
                                                    >
                                                        <FaChartBar size={14} />
                                                    </button>
                                                    <button
                                                        onClick={() => navigate(`/admin/course/${courseId}/student/${prog.student?._id}`)}
                                                        className="text-zinc-500 hover:text-zinc-600 dark:hover:text-zinc-400 p-2 rounded hover:bg-zinc-50 dark:hover:bg-zinc-800 transition-colors sm:opacity-0 sm:group-hover:opacity-100 focus:opacity-100"
                                                        title="View Activity Log"
                                                    >
                                                        <FaHistory size={14} />
                                                    </button>
                                                    {course.allowStudentAI && (
                                                        <>
                                                        <button
                                                            onClick={() => onToggleAIBlock(prog.student?._id)}
                                                            className={`p-2 rounded transition-colors sm:opacity-0 sm:group-hover:opacity-100 focus:opacity-100 ${
                                                                course.aiBlockedStudents?.some(id => id === prog.student?._id || id?.toString() === prog.student?._id)
                                                                    ? 'text-orange-500 hover:text-orange-600 hover:bg-orange-50 dark:hover:bg-orange-900/20'
                                                                    : 'text-zinc-400 hover:text-orange-500 hover:bg-orange-50 dark:hover:bg-orange-900/20'
                                                            }`}
                                                            title={course.aiBlockedStudents?.some(id => id === prog.student?._id || id?.toString() === prog.student?._id)
                                                                ? 'AI Blocked — Click to restore access'
                                                                : 'Restrict student tutor access'
                                                            }
                                                        >
                                                            <FaBan size={14} />
                                                        </button>
                                                        </>
                                                    )}
                                                    <button
                                                        onClick={() => handleRemoveStudent(prog.student?._id, prog.student?.name)}
                                                        className="text-red-400 hover:text-red-600 dark:hover:text-red-400 p-2 rounded hover:bg-red-50 dark:hover:bg-red-900/20 transition-colors sm:opacity-0 sm:group-hover:opacity-100 focus:opacity-100"
                                                        title="Remove Student"
                                                    >
                                                        <FaTrash size={14} />
                                                    </button>
                                                </div>
                                            </td>
                                        </tr>
                                    ))
                                ) : (
                                    <tr><td colSpan="3" className="px-6 py-8 text-center text-xs text-zinc-400">No students found.</td></tr>
                                )}
                            </tbody>
                        </table>
                    </div>

                    {/* Pagination */}
                    <Pagination
                        currentPage={studentPage}
                        totalPages={studentTotalPages}
                        totalItems={studentTotal}
                        itemsPerPage={studentLimit}
                        onPageChange={(newPage) => setStudentPage(newPage)}
                        onLimitChange={(newLimit) => {
                            setStudentLimit(newLimit);
                            setStudentPage(1);
                        }}
                    />
                </div>
            </div>

            {/* Right: Enroll Form */}
            <div>
                <div className="bg-white dark:bg-zinc-900 rounded-xl border border-zinc-200 dark:border-zinc-800 shadow-sm p-6 sticky top-40 transition-colors">
                    <h2 className="text-sm font-semibold text-zinc-900 dark:text-white mb-4 flex items-center gap-2">
                        <FaUserPlus className="text-zinc-400 dark:text-zinc-500" /> Enroll new student
                    </h2>
                    <form onSubmit={handleEnrollStudent} className="space-y-4">
                        <div>
                            <label className="block text-[11px] font-semibold text-zinc-400 dark:text-zinc-500 mb-1">Student email</label>
                            <input
                                type="email"
                                className="w-full rounded-md border border-zinc-300 dark:border-zinc-700 bg-zinc-50 dark:bg-zinc-950 px-3 py-2 text-sm text-zinc-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-zinc-400 transition-colors"
                                value={enrollEmail}
                                onChange={(e) => setEnrollEmail(e.target.value)}
                                placeholder="student@example.com"
                                required
                            />
                        </div>
                        <div>
                            <label className="block text-[11px] font-semibold text-zinc-400 dark:text-zinc-500 mb-1">Parent or guardian email (for absence alerts)</label>
                            <input
                                type="email"
                                className="w-full rounded-md border border-zinc-300 dark:border-zinc-700 bg-zinc-50 dark:bg-zinc-950 px-3 py-2 text-sm text-zinc-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-zinc-400 transition-colors"
                                value={guardianEmail}
                                onChange={(e) => setGuardianEmail(e.target.value)}
                                placeholder="parent@example.com"
                            />
                        </div>
                        <div>
                            <label className="block text-[11px] font-semibold text-zinc-400 dark:text-zinc-500 mb-1">Parent or guardian phone (optional)</label>
                            <input
                                type="tel"
                                className="w-full rounded-md border border-zinc-300 dark:border-zinc-700 bg-zinc-50 dark:bg-zinc-950 px-3 py-2 text-sm text-zinc-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-zinc-400 transition-colors"
                                value={guardianPhone}
                                onChange={(e) => setGuardianPhone(e.target.value)}
                                placeholder="+91 98000 00000"
                            />
                        </div>
                        <button
                            type="submit"
                            disabled={isEnrolling}
                            className="w-full bg-zinc-900 dark:bg-blue-600 text-white py-2.5 rounded-md text-xs font-semibold hover:bg-zinc-800 dark:hover:bg-blue-700 disabled:opacity-70 disabled:cursor-not-allowed transition-colors shadow-sm"
                        >
                            {isEnrolling ? 'Enrolling...' : 'Invite user'}
                        </button>
                        <p className="text-[11px] text-zinc-400 dark:text-zinc-500 leading-relaxed">
                            The user will be immediately enrolled in this course. They must already have an account on the platform.
                        </p>
                    </form>
                </div>

                <div className="bg-white dark:bg-zinc-900 rounded-xl border border-zinc-200 dark:border-zinc-800 shadow-sm p-6 mt-6 transition-colors">
                    <h2 className="text-sm font-semibold text-zinc-900 dark:text-white mb-2 flex items-center gap-2">
                        <FaFileExcel className="text-zinc-400 dark:text-zinc-500" /> Import from Excel
                    </h2>
                    <p className="text-[11px] text-zinc-400 dark:text-zinc-500 leading-relaxed mb-4">
                        Use an .xlsx file. Put the headings in the first row: Email, Parent email, Parent phone. Students need an account already.
                        Importing again updates the parent details of students who are enrolled.
                    </p>
                    <label className={`block w-full text-center bg-zinc-900 dark:bg-blue-600 text-white py-2.5 rounded-md text-xs font-semibold transition-colors shadow-sm ${isImporting ? 'opacity-70' : 'cursor-pointer hover:bg-zinc-800 dark:hover:bg-blue-700'}`}>
                        {isImporting ? 'Importing...' : 'Choose .xlsx file'}
                        <input type="file" accept=".xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" className="sr-only" disabled={isImporting} onChange={handleImport} />
                    </label>
                    {importResult && (
                        <div className="mt-4 text-xs text-zinc-600 dark:text-zinc-300 space-y-2" role="status">
                            <p className="font-semibold">{importResult.added} enrolled, {importResult.updated} updated, {importResult.skipped.length} skipped.</p>
                            {importResult.skipped.length > 0 && (
                                <ul className="max-h-40 overflow-y-auto space-y-1 text-red-600 dark:text-red-400">
                                    {importResult.skipped.map((item, index) => <li key={index}>{item.email || '(blank)'}: {item.reason}</li>)}
                                </ul>
                            )}
                        </div>
                    )}
                </div>
            </div>
        </div>
    );
};

export default StudentsTab;
