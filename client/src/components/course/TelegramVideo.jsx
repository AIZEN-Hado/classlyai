const TelegramVideo = ({ url }) => (
    <div className="absolute inset-0 flex items-center justify-center bg-zinc-900 text-sm">
        <a href={url} target="_blank" rel="noreferrer" className="font-medium text-blue-400 hover:text-blue-300">
            Open in Telegram
        </a>
    </div>
);

export default TelegramVideo;
