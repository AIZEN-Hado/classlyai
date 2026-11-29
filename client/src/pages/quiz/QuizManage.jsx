import { useState, useEffect } from 'react';
import { useParams, useNavigate } from 'react-router-dom';
import api from '../../api/axios';
import { FaArrowLeft, FaPlus, FaEdit, FaTrash, FaChartBar, FaClock, FaCheckCircle, FaTimesCircle, FaQuestionCircle } from 'react-icons/fa';
import { showSuccess, showError } from '../../utils/toast';

const QuizManage = () => {
    const { courseId } = useParams();
    const navigate = useNavigate();

    const [course, setCourse] = useState(null);
    const [quizzes, setQuizzes] = useState([]);
    const [loading, setLoading] = useState(true);
    const [showModal, setShowModal] = useState(false);
    const [editingQuiz, setEditingQuiz] = useState(null);

    // Form state
    const [formData, setFormData] = useState({
        title: '',
        description: '',
        sectionId: '',
        passingScore: 70,
        timeLimit: 0,
        attemptsAllowed: -1,
        isRequired: false,
        questions: []
    });

    // Question form state
    const [showQuestionModal, setShowQuestionModal] = useState(false);
    const [editingQuestionIndex, setEditingQuestionIndex] = useState(null);
    const [questionForm, setQuestionForm] = useState({
        questionText: '',
        questionType: 'mcq',
        options: ['', '', '', ''],
        correctAnswer: 0,
        points: 1
    });

    useEffect(() => {
        fetchData();
    }, [courseId]);

    const fetchData = async () => {
        try {
            const [courseRes, quizzesRes] = await Promise.all([
                api.get(`/courses/${courseId}`),
                api.get(`/quizzes/course/${courseId}`)
            ]);
            setCourse(courseRes.data);
            setQuizzes(quizzesRes.data);
        } catch (error) {
            console.error('Error fetching data:', error);
            showError('Failed to load data');
        } finally {
            setLoading(false);
        }
    };

    const resetForm = () => {
        setFormData({
            title: '',
            description: '',
            sectionId: '',
            passingScore: 70,
            timeLimit: 0,
            attemptsAllowed: -1,
            isRequired: false,
            questions: []
        });
        setEditingQuiz(null);
    };

    const handleOpenCreate = () => {
        resetForm();
        setShowModal(true);
    };

    const handleOpenEdit = (quiz) => {
        setEditingQuiz(quiz);
        setFormData({
            title: quiz.title,
            description: quiz.description || '',
            sectionId: quiz.section || '',
            passingScore: quiz.passingScore,
            timeLimit: quiz.timeLimit,
            attemptsAllowed: quiz.attemptsAllowed,
            isRequired: quiz.isRequired,
            questions: quiz.questions || []
        });
        setShowModal(true);
    };

    const handleSaveQuiz = async () => {
        if (!formData.title.trim()) {
            showError('Please enter a quiz title');
            return;
        }

        if (formData.questions.length === 0) {
            showError('Please add at least one question');
            return;
        }

        try {
            if (editingQuiz) {
                const res = await api.put(`/quizzes/${editingQuiz._id}`, {
                    ...formData,
                    sectionId: formData.sectionId || null
                });
                setQuizzes(quizzes.map(q => q._id === editingQuiz._id ? res.data : q));
                showSuccess('Quiz updated successfully');
            } else {
                const res = await api.post('/quizzes', {
                    courseId,
                    ...formData,
                    sectionId: formData.sectionId || null
                });
                setQuizzes([...quizzes, res.data]);
                showSuccess('Quiz created successfully');
            }
            setShowModal(false);
            resetForm();
        } catch (error) {
            showError(error, 'Failed to save quiz');
        }
    };

    const handleDeleteQuiz = async (quizId) => {
        if (!confirm('Are you sure you want to delete this quiz? All student attempts will be lost.')) return;

        try {
            await api.delete(`/quizzes/${quizId}`);
            setQuizzes(quizzes.filter(q => q._id !== quizId));
            showSuccess('Quiz deleted successfully');
        } catch (error) {
            showError(error, 'Failed to delete quiz');
        }
    };

    const handleToggleActive = async (quiz) => {
        try {
            const res = await api.put(`/quizzes/${quiz._id}`, { isActive: !quiz.isActive });
            setQuizzes(quizzes.map(q => q._id === quiz._id ? res.data : q));
            showSuccess(res.data.isActive ? 'Quiz activated' : 'Quiz deactivated');
        } catch (error) {
            showError('Failed to update quiz status');
        }
    };

    // Question handlers
    const resetQuestionForm = () => {
        setQuestionForm({
            questionText: '',
            questionType: 'mcq',
            options: ['', '', '', ''],
            correctAnswer: 0,
            points: 1
        });
        setEditingQuestionIndex(null);
    };

    const handleAddQuestion = () => {
        resetQuestionForm();
        setShowQuestionModal(true);
    };

    const handleEditQuestion = (index) => {
        const q = formData.questions[index];
        setQuestionForm({
            questionText: q.questionText,
            questionType: q.questionType,
            options: q.questionType === 'mcq' ? [...q.options] : ['', '', '', ''],
            correctAnswer: q.correctAnswer,
            points: q.points
        });
        setEditingQuestionIndex(index);
        setShowQuestionModal(true);
    };

    const handleSaveQuestion = () => {
        if (!questionForm.questionText.trim()) {
            showError('Please enter question text');
            return;
        }

        if (questionForm.questionType === 'mcq') {
            const validOptions = questionForm.options.filter(o => o.trim());
            if (validOptions.length < 2) {
                showError('Please add at least 2 options');
                return;
            }
        }

        const newQuestion = {
            questionText: questionForm.questionText,
            questionType: questionForm.questionType,
            options: questionForm.questionType === 'mcq' ? questionForm.options.filter(o => o.trim()) : [],
            correctAnswer: questionForm.questionType === 'true-false'
                ? questionForm.correctAnswer === 'true' || questionForm.correctAnswer === true
                : questionForm.correctAnswer,
            points: questionForm.points
        };

        if (editingQuestionIndex !== null) {
            const updatedQuestions = [...formData.questions];
            updatedQuestions[editingQuestionIndex] = newQuestion;
            setFormData({ ...formData, questions: updatedQuestions });
        } else {
            setFormData({ ...formData, questions: [...formData.questions, newQuestion] });
        }

        setShowQuestionModal(false);
        resetQuestionForm();
    };

    const handleDeleteQuestion = (index) => {
        setFormData({
            ...formData,
            questions: formData.questions.filter((_, i) => i !== index)
        });
    };

    if (loading) {
        return (
            <div className="min-h-screen bg-zinc-50 dark:bg-zinc-950 flex items-center justify-center">
                <div className="w-8 h-8 border-4 border-blue-600 border-t-transparent rounded-full animate-spin"></div>
            </div>
        );
    }

    return (
        <div className="min-h-screen bg-zinc-50 dark:bg-zinc-950 pb-12 transition-colors">
            {/* Header */}
            <div className="bg-white dark:bg-zinc-900 border-b border-zinc-200 dark:border-zinc-800 sticky top-0 z-10">
                <div className="container mx-auto px-4 h-16 flex items-center justify-between">
                    <div className="flex items-center gap-4 min-w-0">
                        <button
                            onClick={() => navigate(`/admin/course/${courseId}`)}
                            className="p-2 hover:bg-zinc-100 dark:hover:bg-zinc-800 rounded-full transition-colors text-zinc-500"
                        >
                            <FaArrowLeft />
                        </button>
                        <div className="min-w-0">
                            <h1 className="text-lg font-semibold text-zinc-900 dark:text-white truncate">Quizzes</h1>
                            <p className="text-xs text-zinc-500 dark:text-zinc-400 truncate">{course?.title}</p>
                        </div>
                    </div>
                    <div className="flex items-center gap-2">
                        <button
                            onClick={handleOpenCreate}
                            className="bg-blue-600 hover:bg-blue-700 text-white px-4 py-2 rounded-lg text-sm font-medium flex items-center gap-2 transition-colors"
                        >
                            <FaPlus className="text-xs" /> Create quiz
                        </button>
                    </div>
                </div>
            </div>

            <div className="container mx-auto px-4 py-6 max-w-4xl">
                {quizzes.length > 0 ? (
                    <div className="space-y-4">
                        {quizzes.map(quiz => (
                            <div key={quiz._id} className="bg-white dark:bg-zinc-900 rounded-xl border border-zinc-200 dark:border-zinc-800 p-5 transition-colors">
                                <div className="flex items-start justify-between gap-4">
                                    <div className="flex-1 min-w-0">
                                        <div className="flex items-center gap-2 mb-1">
                                            <h3 className="font-medium text-zinc-900 dark:text-white truncate">{quiz.title}</h3>
                                            <span className={`text-[11px] px-2 py-0.5 rounded-full font-medium ${
                                                quiz.isActive
                                                    ? 'bg-green-100 dark:bg-green-900/30 text-green-700 dark:text-green-400'
                                                    : 'bg-zinc-100 dark:bg-zinc-800 text-zinc-500 dark:text-zinc-400'
                                            }`}>
                                                {quiz.isActive ? 'Active' : 'Inactive'}
                                            </span>
                                        </div>
                                        {quiz.description && (
                                            <p className="text-sm text-zinc-500 dark:text-zinc-400 mb-3 line-clamp-2">{quiz.description}</p>
                                        )}
                                        <div className="flex flex-wrap items-center gap-3 text-xs text-zinc-500 dark:text-zinc-400">
                                            <span className="flex items-center gap-1">
                                                <FaQuestionCircle className="text-zinc-400" />
                                                {quiz.questions?.length || 0} questions
                                            </span>
                                            <span className="flex items-center gap-1">
                                                <FaCheckCircle className="text-zinc-400" />
                                                Pass: {quiz.passingScore}%
                                            </span>
                                            {quiz.timeLimit > 0 && (
                                                <span className="flex items-center gap-1">
                                                    <FaClock className="text-zinc-400" />
                                                    {quiz.timeLimit} min
                                                </span>
                                            )}
                                            {quiz.attemptsAllowed > 0 && (
                                                <span>{quiz.attemptsAllowed} attempts max</span>
                                            )}
                                        </div>
                                    </div>
                                    <div className="flex items-center gap-2">
                                        <button
                                            onClick={() => navigate(`/admin/course/${courseId}/quiz/${quiz._id}/analytics`)}
                                            className="p-2 text-zinc-400 hover:text-blue-600 hover:bg-blue-50 dark:hover:bg-blue-900/20 rounded-lg transition-colors"
                                            title="View analytics"
                                        >
                                            <FaChartBar />
                                        </button>
                                        <button
                                            onClick={() => handleOpenEdit(quiz)}
                                            className="p-2 text-zinc-400 hover:text-zinc-900 dark:hover:text-white hover:bg-zinc-100 dark:hover:bg-zinc-800 rounded-lg transition-colors"
                                            title="Edit"
                                        >
                                            <FaEdit />
                                        </button>
                                        <button
                                            onClick={() => handleToggleActive(quiz)}
                                            className={`p-2 rounded-lg transition-colors ${
                                                quiz.isActive
                                                    ? 'text-green-500 hover:bg-green-50 dark:hover:bg-green-900/20'
                                                    : 'text-zinc-400 hover:bg-zinc-100 dark:hover:bg-zinc-800'
                                            }`}
                                            title={quiz.isActive ? 'Deactivate' : 'Activate'}
                                        >
                                            {quiz.isActive ? <FaCheckCircle /> : <FaTimesCircle />}
                                        </button>
                                        <button
                                            onClick={() => handleDeleteQuiz(quiz._id)}
                                            className="p-2 text-zinc-400 hover:text-red-600 hover:bg-red-50 dark:hover:bg-red-900/20 rounded-lg transition-colors"
                                            title="Delete"
                                        >
                                            <FaTrash />
                                        </button>
                                    </div>
                                </div>
                            </div>
                        ))}
                    </div>
                ) : (
                    <div className="text-center py-16 bg-white dark:bg-zinc-900 rounded-2xl border-2 border-dashed border-zinc-200 dark:border-zinc-800">
                        <div className="w-16 h-16 bg-blue-50 dark:bg-blue-900/20 rounded-2xl flex items-center justify-center mx-auto mb-4">
                            <FaQuestionCircle className="text-zinc-400 text-2xl" />
                        </div>
                        <h2 className="text-lg font-medium text-zinc-900 dark:text-white mb-2">No quizzes yet</h2>
                        <p className="text-sm text-zinc-500 dark:text-zinc-400 max-w-sm mx-auto mb-6">
                            Create quizzes to test student understanding and track their progress.
                        </p>
                        <button
                            onClick={handleOpenCreate}
                            className="bg-blue-600 hover:bg-blue-700 text-white px-5 py-2.5 rounded-lg text-sm font-medium inline-flex items-center gap-2 transition-colors"
                        >
                            <FaPlus className="text-xs" /> Create your first quiz
                        </button>
                    </div>
                )}
            </div>

            {/* Quiz Modal */}
            {showModal && (
                <div className="fixed inset-0 bg-black/60 backdrop-blur-sm flex items-start justify-center z-50 p-4 overflow-y-auto">
                    <div className="bg-white dark:bg-zinc-900 rounded-2xl shadow-2xl w-full max-w-2xl my-8 border border-zinc-200 dark:border-zinc-800">
                        <div className="p-6 border-b border-zinc-100 dark:border-zinc-800">
                            <h2 className="text-xl font-medium text-zinc-900 dark:text-white">
                                {editingQuiz ? 'Edit Quiz' : 'Create quiz'}
                            </h2>
                        </div>

                        <div className="p-6 space-y-5 max-h-[60vh] overflow-y-auto">
                            {/* Title */}
                            <div>
                                <label className="block text-sm font-medium text-zinc-700 dark:text-zinc-300 mb-2">Title *</label>
                                <input
                                    type="text"
                                    value={formData.title}
                                    onChange={(e) => setFormData({ ...formData, title: e.target.value })}
                                    className="w-full px-4 py-2.5 rounded-lg border border-zinc-200 dark:border-zinc-700 bg-white dark:bg-zinc-800 text-zinc-900 dark:text-white focus:ring-2 focus:ring-blue-500 outline-none transition"
                                    placeholder="Quiz title"
                                />
                            </div>

                            {/* Description */}
                            <div>
                                <label className="block text-sm font-medium text-zinc-700 dark:text-zinc-300 mb-2">Description</label>
                                <textarea
                                    value={formData.description}
                                    onChange={(e) => setFormData({ ...formData, description: e.target.value })}
                                    rows={2}
                                    className="w-full px-4 py-2.5 rounded-lg border border-zinc-200 dark:border-zinc-700 bg-white dark:bg-zinc-800 text-zinc-900 dark:text-white focus:ring-2 focus:ring-blue-500 outline-none resize-none transition"
                                    placeholder="Optional description"
                                />
                            </div>

                            {/* Section */}
                            <div>
                                <label className="block text-sm font-medium text-zinc-700 dark:text-zinc-300 mb-2">Section (optional)</label>
                                <select
                                    value={formData.sectionId}
                                    onChange={(e) => setFormData({ ...formData, sectionId: e.target.value })}
                                    className="w-full px-4 py-2.5 rounded-lg border border-zinc-200 dark:border-zinc-700 bg-white dark:bg-zinc-800 text-zinc-900 dark:text-white focus:ring-2 focus:ring-blue-500 outline-none transition"
                                >
                                    <option value="">No section (course-wide)</option>
                                    {course?.sections?.map(section => (
                                        <option key={section._id} value={section._id}>{section.title}</option>
                                    ))}
                                </select>
                            </div>

                            {/* Settings Row */}
                            <div className="grid grid-cols-2 sm:grid-cols-4 gap-4">
                                <div>
                                    <label className="block text-xs font-medium text-zinc-600 dark:text-zinc-400 mb-1.5">Pass Score %</label>
                                    <input
                                        type="number"
                                        min="0"
                                        max="100"
                                        value={formData.passingScore}
                                        onChange={(e) => setFormData({ ...formData, passingScore: parseInt(e.target.value) || 0 })}
                                        className="w-full px-3 py-2 rounded-lg border border-zinc-200 dark:border-zinc-700 bg-white dark:bg-zinc-800 text-zinc-900 dark:text-white text-sm focus:ring-2 focus:ring-blue-500 outline-none"
                                    />
                                </div>
                                <div>
                                    <label className="block text-xs font-medium text-zinc-600 dark:text-zinc-400 mb-1.5">Time (min)</label>
                                    <input
                                        type="number"
                                        min="0"
                                        value={formData.timeLimit}
                                        onChange={(e) => setFormData({ ...formData, timeLimit: parseInt(e.target.value) || 0 })}
                                        className="w-full px-3 py-2 rounded-lg border border-zinc-200 dark:border-zinc-700 bg-white dark:bg-zinc-800 text-zinc-900 dark:text-white text-sm focus:ring-2 focus:ring-blue-500 outline-none"
                                        placeholder="0 = no limit"
                                    />
                                </div>
                                <div>
                                    <label className="block text-xs font-medium text-zinc-600 dark:text-zinc-400 mb-1.5">Max attempts</label>
                                    <input
                                        type="number"
                                        min="-1"
                                        value={formData.attemptsAllowed}
                                        onChange={(e) => setFormData({ ...formData, attemptsAllowed: parseInt(e.target.value) })}
                                        className="w-full px-3 py-2 rounded-lg border border-zinc-200 dark:border-zinc-700 bg-white dark:bg-zinc-800 text-zinc-900 dark:text-white text-sm focus:ring-2 focus:ring-blue-500 outline-none"
                                        placeholder="-1 = unlimited"
                                    />
                                </div>
                                <div className="flex items-end">
                                    <label className="flex items-center gap-2 cursor-pointer">
                                        <input
                                            type="checkbox"
                                            checked={formData.isRequired}
                                            onChange={(e) => setFormData({ ...formData, isRequired: e.target.checked })}
                                            className="w-4 h-4 rounded border-zinc-300 text-blue-600 focus:ring-blue-500"
                                        />
                                        <span className="text-sm text-zinc-700 dark:text-zinc-300">Required</span>
                                    </label>
                                </div>
                            </div>

                            {/* Questions */}
                            <div>
                                <div className="flex items-center justify-between mb-3">
                                    <label className="text-sm font-medium text-zinc-700 dark:text-zinc-300">
                                        Questions ({formData.questions.length})
                                    </label>
                                    <button
                                        onClick={handleAddQuestion}
                                        className="text-sm text-blue-600 hover:text-blue-700 font-medium flex items-center gap-1"
                                    >
                                        <FaPlus className="text-xs" /> Add question
                                    </button>
                                </div>

                                {formData.questions.length > 0 ? (
                                    <div className="space-y-2 max-h-48 overflow-y-auto">
                                        {formData.questions.map((q, idx) => (
                                            <div key={idx} className="flex items-center justify-between gap-3 p-3 bg-zinc-50 dark:bg-zinc-800 rounded-lg">
                                                <div className="flex items-center gap-3 min-w-0">
                                                    <span className="w-6 h-6 rounded-full bg-blue-100 dark:bg-blue-900/30 text-blue-600 dark:text-blue-400 text-xs font-semibold flex items-center justify-center shrink-0">
                                                        {idx + 1}
                                                    </span>
                                                    <div className="min-w-0">
                                                        <p className="text-sm text-zinc-900 dark:text-white truncate">{q.questionText}</p>
                                                        <p className="text-xs text-zinc-500">
                                                            {q.questionType.toUpperCase()} • {q.points} pt{q.points !== 1 ? 's' : ''}
                                                        </p>
                                                    </div>
                                                </div>
                                                <div className="flex items-center gap-1 shrink-0">
                                                    <button
                                                        onClick={() => handleEditQuestion(idx)}
                                                        className="p-1.5 text-zinc-400 hover:text-zinc-700 dark:hover:text-white transition-colors"
                                                    >
                                                        <FaEdit size={12} />
                                                    </button>
                                                    <button
                                                        onClick={() => handleDeleteQuestion(idx)}
                                                        className="p-1.5 text-zinc-400 hover:text-red-600 transition-colors"
                                                    >
                                                        <FaTrash size={12} />
                                                    </button>
                                                </div>
                                            </div>
                                        ))}
                                    </div>
                                ) : (
                                    <div className="text-center py-8 bg-zinc-50 dark:bg-zinc-800 rounded-lg border-2 border-dashed border-zinc-200 dark:border-zinc-700">
                                        <p className="text-sm text-zinc-500 dark:text-zinc-400">No questions yet. Add at least one question.</p>
                                    </div>
                                )}
                            </div>
                        </div>

                        <div className="p-6 border-t border-zinc-100 dark:border-zinc-800 flex gap-3">
                            <button
                                onClick={() => { setShowModal(false); resetForm(); }}
                                className="flex-1 bg-zinc-100 dark:bg-zinc-800 hover:bg-zinc-200 dark:hover:bg-zinc-700 text-zinc-700 dark:text-zinc-200 font-medium py-2.5 rounded-lg text-sm transition-colors"
                            >
                                Cancel
                            </button>
                            <button
                                onClick={handleSaveQuiz}
                                className="flex-1 bg-blue-600 hover:bg-blue-700 text-white font-medium py-2.5 rounded-lg text-sm transition-colors"
                            >
                                {editingQuiz ? 'Save changes' : 'Create quiz'}
                            </button>
                        </div>
                    </div>
                </div>
            )}

            {/* Question Modal */}
            {showQuestionModal && (
                <div className="fixed inset-0 bg-black/60 backdrop-blur-sm flex items-center justify-center z-[60] p-4">
                    <div className="bg-white dark:bg-zinc-900 rounded-2xl shadow-2xl w-full max-w-lg border border-zinc-200 dark:border-zinc-800">
                        <div className="p-5 border-b border-zinc-100 dark:border-zinc-800">
                            <h3 className="text-lg font-medium text-zinc-900 dark:text-white">
                                {editingQuestionIndex !== null ? 'Edit Question' : 'Add question'}
                            </h3>
                        </div>

                        <div className="p-5 space-y-4">
                            {/* Question Text */}
                            <div>
                                <label className="block text-sm font-medium text-zinc-700 dark:text-zinc-300 mb-2">Question *</label>
                                <textarea
                                    value={questionForm.questionText}
                                    onChange={(e) => setQuestionForm({ ...questionForm, questionText: e.target.value })}
                                    rows={2}
                                    className="w-full px-4 py-2.5 rounded-lg border border-zinc-200 dark:border-zinc-700 bg-white dark:bg-zinc-800 text-zinc-900 dark:text-white focus:ring-2 focus:ring-blue-500 outline-none resize-none"
                                    placeholder="Enter your question"
                                />
                            </div>

                            {/* Question Type */}
                            <div className="grid grid-cols-2 gap-4">
                                <div>
                                    <label className="block text-sm font-medium text-zinc-700 dark:text-zinc-300 mb-2">Type</label>
                                    <select
                                        value={questionForm.questionType}
                                        onChange={(e) => setQuestionForm({ ...questionForm, questionType: e.target.value, correctAnswer: e.target.value === 'true-false' ? true : 0 })}
                                        className="w-full px-4 py-2.5 rounded-lg border border-zinc-200 dark:border-zinc-700 bg-white dark:bg-zinc-800 text-zinc-900 dark:text-white focus:ring-2 focus:ring-blue-500 outline-none"
                                    >
                                        <option value="mcq">Multiple Choice</option>
                                        <option value="true-false">True/False</option>
                                        <option value="short-answer">Short Answer</option>
                                    </select>
                                </div>
                                <div>
                                    <label className="block text-sm font-medium text-zinc-700 dark:text-zinc-300 mb-2">Points</label>
                                    <input
                                        type="number"
                                        min="1"
                                        value={questionForm.points}
                                        onChange={(e) => setQuestionForm({ ...questionForm, points: parseInt(e.target.value) || 1 })}
                                        className="w-full px-4 py-2.5 rounded-lg border border-zinc-200 dark:border-zinc-700 bg-white dark:bg-zinc-800 text-zinc-900 dark:text-white focus:ring-2 focus:ring-blue-500 outline-none"
                                    />
                                </div>
                            </div>

                            {/* MCQ Options */}
                            {questionForm.questionType === 'mcq' && (
                                <div>
                                    <label className="block text-sm font-medium text-zinc-700 dark:text-zinc-300 mb-2">Options</label>
                                    <div className="space-y-2">
                                        {questionForm.options.map((opt, idx) => (
                                            <div key={idx} className="flex items-center gap-2">
                                                <input
                                                    type="radio"
                                                    name="correctAnswer"
                                                    checked={questionForm.correctAnswer === idx}
                                                    onChange={() => setQuestionForm({ ...questionForm, correctAnswer: idx })}
                                                    className="w-4 h-4 text-blue-600"
                                                />
                                                <input
                                                    type="text"
                                                    value={opt}
                                                    onChange={(e) => {
                                                        const newOpts = [...questionForm.options];
                                                        newOpts[idx] = e.target.value;
                                                        setQuestionForm({ ...questionForm, options: newOpts });
                                                    }}
                                                    className="flex-1 px-3 py-2 rounded-lg border border-zinc-200 dark:border-zinc-700 bg-white dark:bg-zinc-800 text-zinc-900 dark:text-white text-sm focus:ring-2 focus:ring-blue-500 outline-none"
                                                    placeholder={`Option ${idx + 1}`}
                                                />
                                            </div>
                                        ))}
                                    </div>
                                    <p className="text-xs text-zinc-500 mt-2">Select the correct answer</p>
                                </div>
                            )}

                            {/* True/False */}
                            {questionForm.questionType === 'true-false' && (
                                <div>
                                    <label className="block text-sm font-medium text-zinc-700 dark:text-zinc-300 mb-2">Correct answer</label>
                                    <div className="flex gap-4">
                                        <label className="flex items-center gap-2 cursor-pointer">
                                            <input
                                                type="radio"
                                                name="tfAnswer"
                                                checked={questionForm.correctAnswer === true}
                                                onChange={() => setQuestionForm({ ...questionForm, correctAnswer: true })}
                                                className="w-4 h-4 text-blue-600"
                                            />
                                            <span className="text-sm text-zinc-700 dark:text-zinc-300">True</span>
                                        </label>
                                        <label className="flex items-center gap-2 cursor-pointer">
                                            <input
                                                type="radio"
                                                name="tfAnswer"
                                                checked={questionForm.correctAnswer === false}
                                                onChange={() => setQuestionForm({ ...questionForm, correctAnswer: false })}
                                                className="w-4 h-4 text-blue-600"
                                            />
                                            <span className="text-sm text-zinc-700 dark:text-zinc-300">False</span>
                                        </label>
                                    </div>
                                </div>
                            )}

                            {/* Short Answer */}
                            {questionForm.questionType === 'short-answer' && (
                                <div>
                                    <label className="block text-sm font-medium text-zinc-700 dark:text-zinc-300 mb-2">Correct answer</label>
                                    <input
                                        type="text"
                                        value={questionForm.correctAnswer}
                                        onChange={(e) => setQuestionForm({ ...questionForm, correctAnswer: e.target.value })}
                                        className="w-full px-4 py-2.5 rounded-lg border border-zinc-200 dark:border-zinc-700 bg-white dark:bg-zinc-800 text-zinc-900 dark:text-white focus:ring-2 focus:ring-blue-500 outline-none"
                                        placeholder="Expected answer (case-insensitive)"
                                    />
                                </div>
                            )}
                        </div>

                        <div className="p-5 border-t border-zinc-100 dark:border-zinc-800 flex gap-3">
                            <button
                                onClick={() => { setShowQuestionModal(false); resetQuestionForm(); }}
                                className="flex-1 bg-zinc-100 dark:bg-zinc-800 hover:bg-zinc-200 dark:hover:bg-zinc-700 text-zinc-700 dark:text-zinc-200 font-medium py-2.5 rounded-lg text-sm transition-colors"
                            >
                                Cancel
                            </button>
                            <button
                                onClick={handleSaveQuestion}
                                className="flex-1 bg-blue-600 hover:bg-blue-700 text-white font-medium py-2.5 rounded-lg text-sm transition-colors"
                            >
                                {editingQuestionIndex !== null ? 'Update' : 'Add question'}
                            </button>
                        </div>
                    </div>
                </div>
            )}
        </div>
    );
};

export default QuizManage;