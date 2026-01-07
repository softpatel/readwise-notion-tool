require('dotenv').config();
const puppeteer = require('puppeteer');
const { Client } = require('@notionhq/client');
const fs = require('fs');
const path = require('path');

// Verify environment variables
if (!process.env.NOTION_API_KEY || !process.env.NOTION_DATABASE_ID) {
  console.error('Error: Missing NOTION_API_KEY or NOTION_DATABASE_ID in .env file');
  process.exit(1);
}

// Initialize Notion client with the new API version
const notion = new Client({ 
  auth: process.env.NOTION_API_KEY
});

// Configuration
const AMAZON_EMAIL = process.env.AMAZON_EMAIL;
const AMAZON_PASSWORD = process.env.AMAZON_PASSWORD;
const NOTION_DATABASE_ID = process.env.NOTION_DATABASE_ID;
const COOKIES_PATH = path.join(__dirname, 'amazon-cookies.json');

// Cache for data source ID
let dataSourceId = null;

// Save cookies to file
async function saveCookies(page) {
  const cookies = await page.cookies();
  fs.writeFileSync(COOKIES_PATH, JSON.stringify(cookies, null, 2));
  console.log('✓ Session saved for future use');
}

// Load cookies from file
async function loadCookies(page) {
  if (fs.existsSync(COOKIES_PATH)) {
    const cookies = JSON.parse(fs.readFileSync(COOKIES_PATH, 'utf-8'));
    await page.setCookie(...cookies);
    console.log('✓ Loaded saved session');
    return true;
  }
  return false;
}

// Check if already logged in
async function isLoggedIn(page) {
  try {
    // Check if we can access the notebook page without redirect
    const response = await page.goto('https://read.amazon.com/notebook', {
      waitUntil: 'networkidle2',
      timeout: 15000
    });
    
    // If we're on the notebook page (not redirected to login), we're logged in
    const url = page.url();
    return url.includes('read.amazon.com/notebook');
  } catch (error) {
    return false;
  }
}

// Get the data source ID from the database
async function getDataSourceId() {
  if (dataSourceId) return dataSourceId;
  
  try {
    console.log('Getting data source ID from database...');
    
    const database = await notion.databases.retrieve({
      database_id: NOTION_DATABASE_ID
    });
    
    if (database.data_sources && database.data_sources.length > 0) {
      dataSourceId = database.data_sources[0].id;
      console.log('Found data source ID:', dataSourceId);
      return dataSourceId;
    }
    
    throw new Error('No data sources found in database');
  } catch (error) {
    console.error('Error getting data source ID:', error.message);
    throw error;
  }
}

// Scrape Kindle highlights
async function scrapeKindleHighlights() {
  console.log('Launching browser...');
  const browser = await puppeteer.launch({ 
    headless: false,
    defaultViewport: null,
    args: ['--start-maximized']
  });
  
  const page = await browser.newPage();
  
  try {
    // Try to load existing session
    const hadCookies = await loadCookies(page);
    
    // Check if we're already logged in
    if (hadCookies) {
      console.log('Checking if session is still valid...');
      const loggedIn = await isLoggedIn(page);
      
      if (loggedIn) {
        console.log('✓ Already logged in, skipping authentication');
      } else {
        console.log('Session expired, need to login again');
        await performLogin(page);
        await saveCookies(page);
      }
    } else {
      console.log('No saved session found, performing first-time login...');
      await performLogin(page);
      await saveCookies(page);
    }
    
    // Wait for the library to load
    console.log('Waiting for library to load...');
    await page.waitForSelector('#kp-notebook-library', { timeout: 10000 });
    await new Promise(r => setTimeout(r, 2000));
    
    console.log('Getting list of books...');
    
    // Get all book elements from the sidebar
    const bookList = await page.evaluate(() => {
      const books = [];
      const bookElements = document.querySelectorAll('#kp-notebook-library > div');
      
      bookElements.forEach((bookEl, index) => {
        let titleEl = bookEl.querySelector('h2');
        let authorEl = bookEl.querySelector('p');
        
        if (!authorEl) {
          const textElements = bookEl.querySelectorAll('span, div');
          for (const el of textElements) {
            if (el.textContent.includes('By:')) {
              authorEl = el;
              break;
            }
          }
        }
        
        if (titleEl) {
          books.push({
            title: titleEl.textContent.trim(),
            author: authorEl ? authorEl.textContent.replace('By: ', '').trim() : 'Unknown',
            index: index
          });
        }
      });
      
      return books;
    });
    
    console.log(`Found ${bookList.length} books in library`);
    
    const allBooks = [];

    // Get ASINs for all books
    const asins = await page.evaluate(() => {
      const asinElements = document.querySelectorAll('.kp-notebook-library-each-book');
      return Array.from(asinElements).map(el => el.getAttribute("id"));
    });
    
    // Process each book
    for (let i = 0; i < bookList.length; i++) {
      const bookInfo = bookList[i];
      console.log(`\nProcessing book ${i + 1}/${bookList.length}: ${bookInfo.title}`);
      
      try {
        await page.evaluate((index) => {
          const bookElements = document.querySelectorAll('#kp-notebook-library > div a');
          const bookEl = bookElements[index];
          if (bookEl) {
            bookEl.click();
          }
        }, bookInfo.index);
        
        await new Promise(r => setTimeout(r, 3000));
        
        const highlights = await page.evaluate(() => {
          const highlights = [];
          const highlightSpans = document.querySelectorAll('span[id="highlight"]');
          
          highlightSpans.forEach(highlightSpan => {
            const text = highlightSpan.textContent.trim();
            let location = '';
            let currentEl = highlightSpan.parentElement;
            
            for (let i = 0; i < 5 && currentEl; i++) {
              const locationText = currentEl.textContent || '';
              const locMatch = locationText.match(/Location:\s*([\d,]+)/i);
              if (locMatch) {
                location = locMatch[1];
                break;
              }
              currentEl = currentEl.parentElement;
            }
            
            if (text && text.length > 0) {
              highlights.push({
                text: text,
                location: location
              });
            }
          });
          
          return highlights;
        });
        
        console.log(`Found ${highlights.length} highlights`);
        
        if (highlights.length > 0) {       
          const asin = asins[bookInfo.index] || ''; // Match ASIN to the current book index
          
          allBooks.push({
            title: bookInfo.title,
            author: bookInfo.author,
            asin: asin,
            highlights: highlights
          });
        }
        
      } catch (error) {
        console.error(`Error processing book ${bookInfo.title}:`, error.message);
      }
    }
    
    console.log(`\nSuccessfully processed ${allBooks.length} books with highlights`);
    await browser.close();
    return allBooks;
    
  } catch (error) {
    console.error('Error scraping Kindle:', error);
    await browser.close();
    throw error;
  }
}

// Perform login to Amazon
async function performLogin(page) {
  console.log('Navigating to Amazon sign-in...');
  await page.goto('https://read.amazon.com/notebook', {
    waitUntil: 'networkidle2'
  });
  
  console.log('Logging in...');
  await page.type('#ap_email', AMAZON_EMAIL);
  await page.click('#continue');
  await page.waitForSelector('#ap_password', { timeout: 5000 });
  await page.type('#ap_password', AMAZON_PASSWORD);
  await page.click('#signInSubmit');
  
  console.log('\n⚠️  IMPORTANT: You may need to approve this login on your phone/device.');
  console.log('Once approved, the session will be saved for future runs.\n');
  
  // Wait for notebook page to load (this might take time if 2FA is required)
  await page.waitForNavigation({ waitUntil: 'networkidle2', timeout: 120000 });
}

// Find book page in Notion data source
async function findNotionBookPage(title, author) {
  try {
    console.log('Searching Notion for book:', title);
    
    const dsId = await getDataSourceId();
    
    const response = await notion.request({
      path: `data_sources/${dsId}/query`,
      method: 'POST',
      body: {
        filter: {
          property: 'Title',
          title: {
            equals: title
          }
        }
      }
    });
    
    if (response.results && response.results.length > 0) {
      return response.results[0].id;
    }
    return null;
  } catch (error) {
    console.error('Error finding book in Notion:', error.message);
    throw error;
  }
}

// Create new book page in Notion data source
async function createNotionBookPage(book) {
  try {
    const dsId = await getDataSourceId();
    const url = book.asin 
      ? `https://www.amazon.com/gp/product/${book.asin}`
      : '';
    
    const response = await notion.pages.create({
      parent: { 
        type: 'data_source_id',
        data_source_id: dsId 
      },
      properties: {
        Title: {
          title: [{ text: { content: book.title } }]
        },
        Author: {
          rich_text: [{ text: { content: book.author } }]
        },
        ...(url && {
          URL: {
            url: url
          }
        }),
        Category: {
          select: { name: 'Books' }
        },
        Highlights: {
          number: book.highlights.length
        }
      }
    });
    
    console.log(`Created new book page: ${book.title}`);
    return response.id;
  } catch (error) {
    console.error('Error creating book page:', error.message);
    throw error;
  }
}

// Get existing highlights from a Notion page
async function getExistingHighlights(pageId) {
  try {
    const blocks = await notion.blocks.children.list({
      block_id: pageId
    });
    
    const existingHighlights = new Set();
    
    blocks.results.forEach(block => {
      if (block.type === 'quote' && block.quote.rich_text.length > 0) {
        const text = block.quote.rich_text
          .map(t => t.plain_text)
          .join('')
          .trim();
        
        const highlightText = text.split('(Location')[0].trim();
        existingHighlights.add(highlightText);
      }
    });
    
    return existingHighlights;
  } catch (error) {
    console.error('Error getting existing highlights:', error);
    throw error;
  }
}

// Add highlights to Notion page
async function addHighlightsToNotion(pageId, highlights, asin) {
  try {
    const existingHighlights = await getExistingHighlights(pageId);
    
    const newHighlights = highlights.filter(h => 
      !existingHighlights.has(h.text.trim())
    );
    
    if (newHighlights.length === 0) {
      console.log('No new highlights to add');
      return 0;
    }
    
    console.log(`Adding ${newHighlights.length} new highlights...`);
    
    const blocks = newHighlights.map(highlight => {
      const kindleUrl = asin && highlight.location
        ? `https://readwise.io/to_kindle?action=open&asin=${asin}&location=${highlight.location}`
        : null;
      
      const locationText = highlight.location 
        ? `Location ${highlight.location}`
        : 'Location Unknown';
      
      return {
        object: 'block',
        type: 'quote',
        quote: {
          rich_text: [
            {
              type: 'text',
              text: { content: `${highlight.text} ` }
            },
            {
              type: 'text',
              text: { 
                content: `(${locationText})`,
                link: kindleUrl ? { url: kindleUrl } : null
              }
            }
          ]
        }
      };
    });
    
    for (let i = 0; i < blocks.length; i += 100) {
      const batch = blocks.slice(i, i + 100);
      await notion.blocks.children.append({
        block_id: pageId,
        children: batch
      });
    }
    
    await notion.pages.update({
      page_id: pageId,
      properties: {
        Highlights: {
          number: existingHighlights.size + newHighlights.length
        }
      }
    });
    
    return newHighlights.length;
  } catch (error) {
    console.error('Error adding highlights to Notion:', error);
    throw error;
  }
}

// Main sync function
async function syncKindleToNotion() {
  try {
    console.log('Starting Kindle to Notion sync...\n');
    
    const books = await scrapeKindleHighlights();
    
    if (books.length === 0) {
      console.log('No books found with highlights');
      return;
    }
    
    console.log(`\nProcessing ${books.length} books...\n`);
    
    let totalNewHighlights = 0;
    
    for (const book of books) {
      console.log(`\nProcessing: ${book.title}`);
      console.log(`Author: ${book.author}`);
      console.log(`Highlights found: ${book.highlights.length}`);
      
      let pageId = await findNotionBookPage(book.title, book.author);
      
      if (!pageId) {
        pageId = await createNotionBookPage(book);
      } else {
        console.log('Book page found in Notion');
      }
      
      const newCount = await addHighlightsToNotion(
        pageId, 
        book.highlights, 
        book.asin
      );
      
      totalNewHighlights += newCount;
      console.log(`Added ${newCount} new highlights`);
    }
    
    console.log(`\n✓ Sync complete! Added ${totalNewHighlights} total new highlights`);
    
  } catch (error) {
    console.error('\n✗ Sync failed:', error.message);
    throw error;
  }
}

// Run the sync
if (require.main === module) {
  syncKindleToNotion()
    .then(() => process.exit(0))
    .catch(error => {
      console.error(error);
      process.exit(1);
    });
}

module.exports = { syncKindleToNotion };