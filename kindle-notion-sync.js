require('dotenv').config();
const puppeteer = require('puppeteer');
const { Client } = require('@notionhq/client');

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

// Cache for data source ID
let dataSourceId = null;

// Get the data source ID from the database
async function getDataSourceId() {
  if (dataSourceId) return dataSourceId;
  
  try {
    console.log('Getting data source ID from database...');
    
    // Retrieve the database to get its data sources
    const database = await notion.databases.retrieve({
      database_id: NOTION_DATABASE_ID
    });
    
    // Get the first data source (most databases only have one)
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
    // Navigate to Amazon sign-in
    console.log('Navigating to Amazon sign-in...');
    await page.goto('https://read.amazon.com/notebook', {
      waitUntil: 'networkidle2'
    });
    
    // Login
    console.log('Logging in...');
    await page.type('#ap_email', AMAZON_EMAIL);
    await page.click('#continue');
    await page.waitForSelector('#ap_password', { timeout: 5000 });
    await page.type('#ap_password', AMAZON_PASSWORD);
    await page.click('#signInSubmit');
    
    // Wait for notebook page to load
    console.log('Waiting for notebook page...');
    await page.waitForNavigation({ waitUntil: 'networkidle2', timeout: 30000 });
    
    // Wait for the library to load
    await page.waitForSelector('#kp-notebook-library', { timeout: 10000 });
    await new Promise(r => setTimeout(r, 2000));
    
    console.log('Getting list of books...');
    
    // Get all book elements from the sidebar
    const bookList = await page.evaluate(() => {
      const books = [];
      const bookElements = document.querySelectorAll('#kp-notebook-library > div');
      
      bookElements.forEach((bookEl, index) => {
        // Try to find title
        let titleEl = bookEl.querySelector('h2');
        
        // Try to find author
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
    
    // Process each book
    for (let i = 0; i < bookList.length; i++) {
      const bookInfo = bookList[i];
      console.log(`\nProcessing book ${i + 1}/${bookList.length}: ${bookInfo.title}`);
      
      try {
        // Click on the book in the sidebar
        await page.evaluate((index) => {
          const bookElements = document.querySelectorAll('#kp-notebook-library > div a');
          const bookEl = bookElements[index];
          if (bookEl) {
            bookEl.click();
          }
        }, bookInfo.index);
        
        // Wait for highlights to load
        await new Promise(r => setTimeout(r, 3000));
        
        // Extract highlights from the right panel
        const highlights = await page.evaluate(() => {
          const highlights = [];
          
          // Find all highlight containers - look for spans with id="highlight"
          const highlightSpans = document.querySelectorAll('span[id="highlight"]');
          
          highlightSpans.forEach(highlightSpan => {
            // Get the highlight text
            const text = highlightSpan.textContent.trim();
            
            // Look for location in the parent or nearby elements
            let location = '';
            let currentEl = highlightSpan.parentElement;
            
            // Search up the DOM tree for location info
            for (let i = 0; i < 5 && currentEl; i++) {
              const locationText = currentEl.textContent;
              const locMatch = locationText.match(/Location:\s*(\d+)/i);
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
          // Try to get ASIN from the page
          const asin = await page.evaluate(() => {
            const links = document.querySelectorAll('a[href*="asin"]');
            for (const link of links) {
              const match = link.href.match(/asin[=/]([A-Z0-9]{10})/i);
              if (match) return match[1];
            }
            return '';
          });
          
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

// Find book page in Notion data source
async function findNotionBookPage(title, author) {
  try {
    console.log('Searching Notion for book:', title);
    
    const dsId = await getDataSourceId();
    
    // Use the new data source query endpoint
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
    
    // Create page with data_source_id parent (new API)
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
        
        // Extract just the highlight text (before location)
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
    // Get existing highlights to avoid duplicates
    const existingHighlights = await getExistingHighlights(pageId);
    
    // Filter out duplicates
    const newHighlights = highlights.filter(h => 
      !existingHighlights.has(h.text.trim())
    );
    
    if (newHighlights.length === 0) {
      console.log('No new highlights to add');
      return 0;
    }
    
    console.log(`Adding ${newHighlights.length} new highlights...`);
    
    // Create blocks for new highlights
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
    
    // Append blocks to page (in batches of 100, Notion limit)
    for (let i = 0; i < blocks.length; i += 100) {
      const batch = blocks.slice(i, i + 100);
      await notion.blocks.children.append({
        block_id: pageId,
        children: batch
      });
    }
    
    // Update highlight count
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
    
    // Step 1: Scrape Kindle highlights
    const books = await scrapeKindleHighlights();
    
    if (books.length === 0) {
      console.log('No books found with highlights');
      return;
    }
    
    console.log(`\nProcessing ${books.length} books...\n`);
    
    // Step 2: Process each book
    let totalNewHighlights = 0;
    
    for (const book of books) {
      console.log(`\nProcessing: ${book.title}`);
      console.log(`Author: ${book.author}`);
      console.log(`Highlights found: ${book.highlights.length}`);
      
      // Find or create book page
      let pageId = await findNotionBookPage(book.title, book.author);
      
      if (!pageId) {
        pageId = await createNotionBookPage(book);
      } else {
        console.log('Book page found in Notion');
      }
      
      // Add highlights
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