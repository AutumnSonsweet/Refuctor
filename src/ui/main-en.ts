import '../styles/base.css';
import { PAGE_EXAMPLES } from '../examples/page.ts';
import { startApp } from './app.ts';
import { EN_STRINGS } from './strings/en.ts';

startApp({ strings: EN_STRINGS, examples: PAGE_EXAMPLES });
