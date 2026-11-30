import React from 'react';
import ReactPlayer from 'react-player';
import { FaPlayCircle, FaBookOpen } from 'react-icons/fa';

// Wrapper to add the external link button
const PlayerWrapper = ({ url, children }) => (
    <div className="relative w-full h-full group">
        {children}
        <div className="absolute top-4 right-4 z-20 opacity-0 group-hover:opacity-100 transition-opacity">
            <a
                href={url}
                target="_blank"
                rel="noreferrer"
                className="bg-black/70 hover:bg-black text-white px-3 py-1.5 rounded-md text-xs font-medium flex items-center gap-2 backdrop-blur-sm transition"
            >
                <FaPlayCircle /> Open original link
            </a>
        </div>
    </div>
);

const VideoPlayer = ({ url, onProgress, onDuration, onEnded }) => {
    // Helper to determine player type
    const getPlayerType = (url) => {
        if (!url) return 'none';
        if (url.includes('youtube.com') || url.includes('youtu.be')) return 'youtube';
        if (url.includes('drive.google.com')) return 'google-drive';
        if (url.includes('t.me')) return 'telegram';
        return 'react-player';
    };

    const type = getPlayerType(url);

    if (type === 'none') {
        return (
            <div className="absolute inset-0 flex items-center justify-center bg-zinc-900 text-zinc-500 flex-col">
                <FaBookOpen className="text-3xl mb-4 text-zinc-600" />
                <span className="font-medium">No video resource</span>
            </div>
        );
    }

    if (type === 'telegram') {
        return (
            <PlayerWrapper url={url}>
                <div className="w-full h-full bg-zinc-900 flex flex-col items-center justify-center relative">
                    <div className="text-center p-6 z-10">
                        <div className="w-16 h-16 bg-blue-600 rounded-full flex items-center justify-center text-white text-3xl mx-auto mb-4 shadow-lg ">
                            <FaPlayCircle />
                        </div>
                        <h3 className="text-white font-semibold text-lg mb-2">Telegram video</h3>
                        <p className="text-zinc-400 text-sm mb-6 max-w-sm mx-auto">
                            This content is hosted on Telegram. If it doesn't play automatically, please open it directly.
                        </p>
                        <a
                            href={url}
                            target="_blank"
                            rel="noreferrer"
                            className="inline-flex items-center gap-2 bg-blue-600 hover:bg-blue-700 text-white px-6 py-2.5 rounded-lg font-medium transition shadow-lg "
                        >
                            View on Telegram
                        </a>
                    </div>
                </div>
            </PlayerWrapper>
        );
    }

    if (type === 'google-drive') {
        // Convert view/sharing link to preview for embedding
        // e.g., https://drive.google.com/file/d/VIDEO_ID/view?usp=sharing
        // to    https://drive.google.com/file/d/VIDEO_ID/preview
        let embedUrl = url;
        if (url.includes('/view')) {
            embedUrl = url.replace('/view', '/preview');
        } else if (!url.includes('/preview')) {
            // If it doesn't have view or preview, it might be a folder or strange link.
            // Try appending preview if it looks like a file link
            embedUrl = `${url}/preview`;
        }

        return (
            <PlayerWrapper url={url}>
                <iframe
                    src={embedUrl}
                    className="w-full h-full"
                    frameBorder="0"
                    allowFullScreen
                    title="Google Drive Video"
                ></iframe>
            </PlayerWrapper>
        );
    }

    // YouTube: Use ReactPlayer with clean embed config
    if (type === 'youtube') {
        return (
            <PlayerWrapper url={url}>
                <div className="relative w-full h-full bg-black flex items-center justify-center">
                    <ReactPlayer
                        url={url}
                        width="100%"
                        height="100%"
                        controls={true}
                        playing={false}
                        onProgress={onProgress}
                        onDuration={onDuration}
                        onEnded={onEnded}
                        onError={(e) => console.log('ReactPlayer Error:', e)}
                        config={{
                            youtube: {
                                playerVars: {
                                    rel: 0,
                                    modestbranding: 1,
                                    iv_load_policy: 3,
                                    fs: 1,
                                    cc_load_policy: 0,
                                    origin: window.location.origin,
                                },
                            },
                        }}
                    />
                </div>
            </PlayerWrapper>
        );
    }

    // Default: Use ReactPlayer (Handles Direct Files, SoundCloud, Twitch, etc.)
    return (
        <PlayerWrapper url={url}>
            <div className="relative w-full h-full bg-black flex items-center justify-center">
                <ReactPlayer
                    url={url}
                    width="100%"
                    height="100%"
                    controls={true}
                    playing={false}
                    onProgress={onProgress}
                    onDuration={onDuration}
                    onEnded={onEnded}
                    onError={(e) => console.log('ReactPlayer Error:', e)}
                />
            </div>
        </PlayerWrapper>
    );
};

export default VideoPlayer;
