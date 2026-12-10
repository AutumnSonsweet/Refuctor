import '../styles/base.css';
import { PAGE_EXAMPLES } from '../examples/page.ts';
import { startApp } from './app.ts';
import { ZH_STRINGS } from './strings/zh.ts';

startApp({ strings: ZH_STRINGS, examples: PAGE_EXAMPLES });
