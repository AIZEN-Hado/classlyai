import { useEffect, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import AIChatPanel from '../../components/chat/AIChatPanel';
import api from '../../api/axios';

const AIChatPage = () => {
    const [params, setParams] = useSearchParams();
    const [courses, setCourses] = useState([]);
    const courseId = params.get('courseId');

    useEffect(() => {
        let current = true;
        api.get('/courses/my/enrolled').then(({ data }) => {
            if (current) setCourses(data.map(item => item.course).filter(Boolean));
        }).catch(() => {});
        return () => { current = false; };
    }, []);

    return (
        <main className="mx-auto max-w-5xl space-y-5 px-4 py-8">
            <h1 className="text-2xl font-semibold">Course tutor</h1>
            <label className="flex items-center gap-2 text-sm">
                Course
                <select value={courseId ?? ''} onChange={event => setParams(event.target.value ? { courseId: event.target.value } : {})}
                    className="rounded-md border border-zinc-300 bg-transparent px-2 py-1 dark:border-zinc-700">
                    <option value="">Select a course</option>
                    {courseId && !courses.some(course => course._id === courseId) && <option value={courseId}>Selected course</option>}
                    {courses.map(course => <option key={course._id} value={course._id}>{course.title}</option>)}
                </select>
            </label>
            {courseId && <AIChatPanel courseId={courseId} />}
        </main>
    );
};

export default AIChatPage;
