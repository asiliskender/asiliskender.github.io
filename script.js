// Scramble effect: hovering a title made of "<prefix>.<span class="scramble">asiliskender</span>"
// shuffles the letters of the span and settles them back one by one.
// Used on the home page, the now page and the notes header.

const SCRAMBLE_CHARS = 'abcdefghijklmnopqrstuvwxyzığüşöç';

const scrambleText = (element) => {
    if (element.dataset.scrambling) return;
    element.dataset.scrambling = 'true';

    const originalText = element.dataset.text || element.textContent;
    element.dataset.text = originalText;
    let iterations = 0;

    // Store original width to prevent layout shift
    element.style.width = element.offsetWidth + 'px';
    element.style.display = 'inline-block';

    const interval = setInterval(() => {
        element.textContent = originalText
            .split('')
            .map((letter, index) => {
                if (index < iterations) {
                    return originalText[index];
                }
                return SCRAMBLE_CHARS[Math.floor(Math.random() * SCRAMBLE_CHARS.length)];
            })
            .join('');

        if (iterations >= originalText.length) {
            clearInterval(interval);
            element.textContent = originalText;
            delete element.dataset.scrambling;
            // Remove width constraint after animation
            setTimeout(() => {
                element.style.width = 'auto';
            }, 100);
        }

        iterations += 1 / 2;
    }, 50);
};

// Hovering the whole title (not only the scrambling part) starts the effect.
const initScramble = () => {
    document.querySelectorAll('.scramble').forEach((element) => {
        const trigger = element.closest('.name, h1, .site-title') || element;
        trigger.addEventListener('mouseenter', () => scrambleText(element));
    });
};

if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', initScramble);
} else {
    initScramble();
}
