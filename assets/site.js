const links = [...document.querySelectorAll('.gallery-open')];
const lightbox = document.querySelector('#lightbox');
const title = document.querySelector('#lightbox-title');
const image = document.querySelector('#lightbox-image');
const caption = document.querySelector('#lightbox-caption');
const position = document.querySelector('#lightbox-position');
let selected = 0;

function showScreenshot(index) {
  selected = (index + links.length) % links.length;
  const link = links[selected];
  const figure = link.closest('figure');
  title.textContent = figure.querySelector('figcaption strong').textContent;
  caption.textContent = figure.querySelector('figcaption span').textContent;
  image.alt = link.querySelector('img').alt;
  image.src = link.href;
  position.textContent = `${selected + 1} of ${links.length}`;
}

if (typeof lightbox?.showModal === 'function') {
  links.forEach((link, index) => link.addEventListener('click', (event) => {
    if (event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    showScreenshot(index);
    lightbox.showModal();
  }));

  document.querySelector('#lightbox-prev').addEventListener('click', () => showScreenshot(selected - 1));
  document.querySelector('#lightbox-next').addEventListener('click', () => showScreenshot(selected + 1));
  lightbox.addEventListener('keydown', (event) => {
    if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
    event.preventDefault();
    showScreenshot(selected + (event.key === 'ArrowRight' ? 1 : -1));
  });
  lightbox.addEventListener('click', (event) => {
    if (event.target !== lightbox) return;
    const { left, right, top, bottom } = lightbox.getBoundingClientRect();
    if (event.clientX < left || event.clientX > right || event.clientY < top || event.clientY > bottom) lightbox.close();
  });
}
