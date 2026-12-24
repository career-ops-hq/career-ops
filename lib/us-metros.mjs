/**
 * us-metros.mjs — principal cities of US metropolitan statistical areas.
 *
 * Source: US Census Bureau, "List 2. Principal cities of metropolitan and
 * micropolitan statistical areas, July 2023"
 * (https://www.census.gov/geographies/reference-files/time-series/demo/metro-micro/delineation-files.html).
 * Metropolitan areas with two or more principal cities, Puerto Rico excluded.
 * Each line is the area's first-named city with its state, then its other
 * principal cities; a city in another state carries that state.
 */
export const US_METRO_SPEC = `
Albany, NY|Schenectady|Troy
Allentown, PA|Bethlehem
Amherst Town, MA|Northampton
Anniston, AL|Oxford
Atlanta, GA|Alpharetta|Dunwoody|Marietta|Roswell|Sandy Springs
Atlantic City, NJ|Hammonton
Auburn, AL|Opelika
Austin, TX|Georgetown|Round Rock|San Marcos
Bakersfield, CA|Delano
Baltimore, MD|Columbia|Towson
Beaumont, TX|Port Arthur
Blacksburg, VA|Christiansburg|Radford
Boston, MA|Cambridge|Framingham|Newton|Waltham
Bremerton, WA|Port Orchard|Silverdale
Bridgeport, CT|Danbury|Stamford
Brownsville, TX|Harlingen
Brunswick, GA|St. Simons
Buffalo, NY|Cheektowaga
Burlington, VT|South Burlington
Canton, OH|Massillon
Cape Coral, FL|Fort Myers
Champaign, IL|Urbana
Charleston, SC|North Charleston
Charlotte, NC|Concord|Gastonia|Mooresville|Rock Hill, SC
Chicago, IL|Bolingbrook|Des Plaines|Downers Grove|Elgin|Evanston|Naperville|Schaumburg|Skokie
College Station, TX|Bryan
Crestview, FL|Destin|Fort Walton Beach
Dallas, TX|Arlington|Denton|Fort Worth|Grapevine|Irving|Plano|Richardson
Daphne, AL|Fairhope|Foley|Gulf Shores
Davenport, IA|Moline, IL|Rock Island, IL
Dayton, OH|Beavercreek|Kettering
Deltona, FL|Daytona Beach|DeLand|Ormond Beach
Denver, CO|Aurora|Broomfield|Centennial|Commerce City
Des Moines, IA|West Des Moines
Detroit, MI|Dearborn|Farmington Hills|Livonia|Novi|Pontiac|Southfield|Troy|Warren
Durham, NC|Chapel Hill
Elkhart, IN|Goshen
Eugene, OR|Springfield
Fairbanks, AK|College
Fayetteville, AR|Bentonville|Rogers|Springdale
Florence, AL|Muscle Shoals
Fort Collins, CO|Loveland
Grand Rapids, MI|Kentwood|Wyoming
Greensboro, NC|High Point
Greenville, SC|Anderson|Greer|Mauldin
Gulfport, MS|Biloxi
Hagerstown, MD|Martinsburg, WV
Hanford, CA|Corcoran
Harrisburg, PA|Carlisle
Hartford, CT|East Hartford|Middletown|West Hartford
Hickory, NC|Lenoir|Morganton
Hilton Head Island, SC|Beaufort|Bluffton|Port Royal
Houma, LA|Bayou Cane|Thibodaux
Houston, TX|Baytown|Conroe|Galveston|Pasadena|Sugar Land|Texas City|The Woodlands
Huntington, WV|Ashland, KY
Indianapolis, IN|Anderson|Carmel|Greenwood
Janesville, WI|Beloit
Kahului, HI|Wailuku
Kalamazoo, MI|Portage
Kansas City, MO|Kansas City, KS|Lenexa, KS|Overland Park, KS
Kennewick, WA|Richland
Killeen, TX|Temple
Kingsport, TN|Bristol
Kiryas Joel, NY|Newburgh|Poughkeepsie|Woodbury
La Crosse, WI|Onalaska
Lafayette, IN|West Lafayette
Lake Havasu City, AZ|Kingman
Lakeland, FL|Winter Haven
Lansing, MI|East Lansing
Las Vegas, NV|Henderson|North Las Vegas|Paradise
Lewiston, ME|Auburn
Little Rock, AR|Conway|North Little Rock
Longview, WA|Kelso
Los Angeles, CA|Anaheim|Arcadia|Burbank|Carson|Costa Mesa|Cypress|Fountain Valley|Gardena|Glendale|Irvine|Long Beach|Newport Beach|Orange|Pasadena|Santa Ana|Santa Monica|Torrance|Tustin
Manchester, NH|Nashua
McAllen, TX|Edinburg|Mission|Pharr
Miami, FL|Boca Raton|Deerfield Beach|Delray Beach|Doral|Fort Lauderdale|Jupiter|Kendall|Miami Beach|Palm Beach Gardens|Pompano Beach|Sunrise|West Palm Beach
Michigan City, IN|La Porte
Milwaukee, WI|Waukesha
Minneapolis, MN|Bloomington|Burnsville|Eagan|Eden Prairie|Edina|Minnetonka|Plymouth|St. Louis Park|St. Paul
Mount Vernon, WA|Anacortes
Muskegon, MI|Norton Shores
Myrtle Beach, SC|Conway|North Myrtle Beach
Naples, FL|Marco Island
Nashville, TN|Franklin|Murfreesboro|Smyrna
New Orleans, LA|Metairie
New York, NY|Jersey City, NJ|Lakewood, NJ|New Brunswick, NJ|Newark, NJ|White Plains
North Port, FL|Bradenton|Lakewood Ranch|Sarasota|Venice
Norwich, CT|New London|Willimantic
Olympia, WA|Lacey|Tumwater
Orlando, FL|Kissimmee|Sanford
Oshkosh, WI|Neenah
Oxnard, CA|Camarillo|Thousand Oaks|Ventura
Palm Bay, FL|Melbourne|Titusville
Panama City, FL|Panama City Beach
Parkersburg, WV|Vienna
Pensacola, FL|Brent|Ferry Pass
Philadelphia, PA|Wilmington, DE|Camden, NJ
Phoenix, AZ|Casa Grande|Chandler|Gilbert|Mesa|Scottsdale|Tempe
Pinehurst, NC|Southern Pines
Portland, ME|South Portland
Portland, OR|Beaverton|Hillsboro|Tigard|Vancouver, WA
Prescott Valley, AZ|Prescott
Providence, RI|Warwick
Provo, UT|Lehi|Orem
Racine, WI|Mount Pleasant
Raleigh, NC|Cary
Riverside, CA|Chino|Corona|Ontario|Palm Desert|Redlands|San Bernardino|Temecula
Sacramento, CA|Folsom|Rancho Cordova|Roseville|West Sacramento
St. Louis, MO|St. Charles
Salt Lake City, UT|Murray
San Antonio, TX|New Braunfels
San Diego, CA|Carlsbad|Chula Vista|Encinitas
San Francisco, CA|Berkeley|Fremont|Livermore|Oakland|Pleasanton|Redwood City|San Mateo|San Rafael|San Ramon|South San Francisco|Walnut Creek
San Jose, CA|Cupertino|Milpitas|Mountain View|Palo Alto|Santa Clara|Sunnyvale
San Luis Obispo, CA|Paso Robles
Santa Cruz, CA|Watsonville
Santa Maria, CA|Santa Barbara
Santa Rosa, CA|Petaluma
Scranton, PA|Wilkes-Barre
Seattle, WA|Auburn|Bellevue|Everett|Kent|Lakewood|Redmond|Renton|Tacoma
Sebastian, FL|Vero Beach|West Vero Corridor
Sherman, TX|Denison
Shreveport, LA|Bossier City
Sierra Vista, AZ|Douglas
Slidell, LA|Covington|Mandeville
South Bend, IN|Mishawaka
Spokane, WA|Spokane Valley
Staunton, VA|Stuarts Draft
Stockton, CA|Lodi
Tampa, FL|Clearwater|Largo|Pinellas Park|St. Petersburg
Trenton, NJ|Princeton
Utica, NY|Rome
Virginia Beach, VA|Chesapeake|Newport News|Norfolk|Portsmouth
Washington, DC|Bethesda, MD|Frederick, MD|Gaithersburg, MD|North Bethesda, MD|Rockville, MD|Alexandria, VA|Arlington, VA|McLean, VA|Reston, VA
Waterbury, CT|Shelton
Waterloo, IA|Cedar Falls
Watertown, NY|Fort Drum
Weirton, WV|Steubenville, OH
Wenatchee, WA|East Wenatchee
Wildwood, FL|The Villages
York, PA|Hanover
Youngstown, OH|Warren
`;
